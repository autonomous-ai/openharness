import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import type { SubmissionReader } from './submissionReader.js'
import { appMessage } from '../testing/appMessage.js'
import { scrolledBack } from '../testing/paneShapes.js'
import { readFileSync } from 'node:fs'
import { AsyncResource, createHook, executionAsyncId } from 'node:async_hooks'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_WITHIN_MS, fingerprint, GONE, LEFT_IN_BOX, LEFT_UNREADABLE, LEFT_UNSURE, OPENCLAW_NOT_READY, PANE_WAIT_MAX_MS, SessionInputController, STOPPED_FIRST, type LeftEnd, type MessageOutcome, type MessageReceipt, type SessionInputDeps, type StopSource } from './sessionInput.js'
import { readOpenclawScreen } from '../engines/openclaw/contract.js'
import { MoveGate } from './hostMove/gate.js'
import { messageHoldText, messageStillWaitsText, type MessageHold } from './messageHolds.js'
import type { RegisteredSession } from './registry.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalActionRejected, terminalEnterWithheld, type ProcessIdentity, type TerminalActionResult } from './terminalTypes.js'
import { createScreens } from '../core/engines/screens.js'
import { createSubmissions } from '../core/engines/submissions.js'
import { screenFor } from '../engines/screens.js'
import { submissionFor } from '../engines/submissions.js'
import { stopPolicy, submissionPolicy } from '../engines/submissionPolicies.js'
import { visibleTerminal } from '../engines/kit/submission.js'

function session(engine: RegisteredSession['engine'] = 'codex'): RegisteredSession {
  return {
    schemaVersion: 2,
    active: true,
    sessionId: 's1', engine, launcherId: 'h1', agentId: 'h1', boundAt: 0, transcriptPath: '/tmp/s1.jsonl', projectDir: 'tmp', cwd: '/tmp',
    tmuxPane: '%1', source: null, title: null, model: null, cliVersion: null, processIdentity: null,
    runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux\u0000%1',
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
  }
}

/**
 * The composers as the engines draw them, which a message is typed into only when on screen
 * (composerScreen.ts): Claude Code's ruled box and Codex's bold `›` row under a blank one.
 */
const claudeBox = (draft: string, above = '● Done.\n\n') => `${above}${'─'.repeat(40)}\n❯ ${draft}\n${'─'.repeat(40)}\n  ? for shortcuts`
const codexComposer = (draft: string, footer = '  ? for shortcuts') => `\n\u001b[1m›\u001b[0m ${draft}\n\n${footer}`
/** [deps] of an engine whose turn is drawn, as a Stop must read it to press its key, until that key is in. */
const untilStopped = <T extends Pick<SessionInputDeps, 'sendKey' | 'capture'>>(deps: T, box = claudeBox): T => {
  let stopped = false
  const sendKey: SessionInputDeps['sendKey'] = async (...pressed) => {
    const done = await deps.sendKey(...pressed)
    if (pressed[1] === 'Escape') stopped ||= typeof done !== 'object' || done.dispatch !== 'not_started'
    return done
  }
  return { ...deps, sendKey, capture: async (id: string) => stopped ? await deps.capture?.(id) ?? box('') : box('', '✻ Working… (3s)\n\n') }
}
/** [write], into an engine that says it took each paste a moment after, as Claude Code's prompt hook does (core/main.ts
 *  `onPromptHook`): a message typed into its running turn is sent, and a delivery answered, on that word (#6398). */
const sayingTaken = <A extends unknown[], R>(controller: () => SessionInputController, write: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => { const typed = await write(...args); setTimeout(() => controller().promptTaken('h1')); return typed }
/** The same, its pane an idle one until [work]: for a message typed there first. */
const workingLater = () => {
  let idle = true
  const deps = untilStopped<Pick<SessionInputDeps, 'sendKey' | 'capture'>>({ sendKey: async () => true })
  return { deps: { ...deps, capture: async (id: string) => idle ? claudeBox('') : await deps.capture!(id) }, work: () => { idle = false } }
}
/** A box Harness left nothing in, which tells a message sent before a Stop from one sent after, as core/leftInBox.ts does. */
const nothingLeft = (): NonNullable<SessionInputDeps['left']> => {
  let stops = 0
  return { look: async () => ({ end: 'gone' }), touch: () => {}, has: () => false, keep: () => {}, back: () => {}, holds: async () => null, turnStarted: async () => {},
    stopped: () => false, entered: () => false, forget: () => {}, stop: () => { stops++ }, going: () => { const before = stops; return () => stops === before } }
}

/** agy's own screens, captured. */
const agyScreen = (name: string) => readFileSync(new URL(`../engines/agy/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const agyBox = (draft: string) => `${'─'.repeat(40)}\n> ${draft}\n${'─'.repeat(40)}${draft ? '' : '\n? for shortcuts'}`

describe('SessionInputController', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps successful bursts below the measured cost of discarded ticket-removal arrays', async () => {
    const scope = new AsyncResource('input-burst-allocation-fixture'), owned = new Set([scope.asyncId()])
    const hook = createHook({ init(id, _type, trigger) { if (owned.has(trigger)) owned.add(id) } })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const species = Object.getOwnPropertyDescriptor(Array, Symbol.species)!
    let arrays = 0, submitted = 0, received = 0, invalid = 0, resolveWrite!: () => void
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async () => true, sendKey: async () => true,
      onError: (_id, message) => { throw new Error(message) },
      onSubmitted: () => { submitted++; resolveWrite() },
    })
    // Observe standard ArraySpeciesCreate allocations, without inspecting the controller's private queues.
    Object.defineProperty(Array, Symbol.species, { configurable: true, get() {
      if (owned.has(executionAsyncId())) arrays++
      return this
    } })
    hook.enable()
    try {
      await scope.runInAsyncScope(async () => {
        for (let i = 0; i < 100; i++) {
          let writes = 0
          const written = new Promise<void>(resolve => { resolveWrite = () => { if (++writes === 2) resolve() } })
          const receipt = (outcome: string) => { received++; if (outcome !== 'taken' && outcome !== 'started') invalid++ }
          controller.submit('s1', 'burst input', undefined, receipt)
          controller.submit('s1', 'burst input', undefined, receipt)
          await written
          controller.onTurnStarted('s1', 'burst input')
          controller.onTurnEnded('s1')
          await new Promise<void>(resolve => setImmediate(resolve))
        }
      })
    } finally {
      hook.disable()
      Object.defineProperty(Array, Symbol.species, species)
      scope.emitDestroy()
      controller.forget('s1')
      log.mockRestore()
    }
    expect({ submitted, received, invalid }).toEqual({ submitted: 200, received: 200, invalid: 0 })
    expect(arrays).toBeLessThanOrEqual(401)
  })

  it('avoids redundant ready-reader and write-settlement Promise continuations', async () => {
    // Profiles found unnecessary reader waits and separate catch/then settlement on every ready message.
    // Count only this caller's descendants, so the test runner and other tests cannot spend its budget.
    const scope = new AsyncResource('input-allocation-fixture'), owned = new Set([scope.asyncId()])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    let promises = 0, submitted = 0, received = 0, resolveWrite!: () => void
    const hook = createHook({ init(id, type, trigger) {
      if (!owned.has(trigger)) return
      owned.add(id)
      if (type === 'PROMISE') promises++
    } })
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      engineStarting: () => null, inject: async () => true, sendKey: async () => true,
      onError: (_id, message) => { throw new Error(message) },
      onSubmitted: () => { submitted++; resolveWrite() },
    })
    hook.enable()
    try {
      await scope.runInAsyncScope(async () => {
        for (let i = 0; i < 100; i++) {
          const written = new Promise<void>(resolve => { resolveWrite = resolve })
          controller.submit('s1', 'ready input', undefined, outcome => {
            expect(outcome).toBe('started')
            received++
          })
          await written
          controller.onTurnStarted('s1', 'ready input')
          controller.onTurnEnded('s1')
          await new Promise<void>(resolve => setImmediate(resolve))
        }
      })
    } finally {
      hook.disable()
      scope.emitDestroy()
      controller.forget('s1')
      log.mockRestore()
    }
    expect({ submitted, received }).toEqual({ submitted: 100, received: 100 })
    expect(promises).toBeLessThanOrEqual(1_802)
  })

  describe('a message not typed because of what its pane shows', () => {
    const held = (reason: string): TerminalActionResult => ({ state: 'failed', dispatch: 'not_started', reason })

    it.each([
      ['codex', 'rewind_picker_open', 'Codex is browsing its transcript, where Enter would rewind the conversation. Close it with Esc in its terminal, then send the message again.'],
      ['claude', 'rewind_picker_open', 'Claude Code has its Rewind menu open, where Enter would pick a point to rewind to. Close it with Esc in its terminal, then send the message again.'],
      ['claude', 'permission_open', 'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.'],
      ['codex', 'question_open', 'Codex is asking you a question. Answer it first, in the app or in its terminal, then send the message again.'],
    ] as const)('%s, %s: tells the person why and what to do, asks no lease again, and awaits nothing', async (engine, reason, text) => {
      const onError = vi.fn(), onSubmitted = vi.fn(), sleep = vi.fn(async () => {})
      const inject = vi.fn(async () => held(reason))
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(engine), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, onSubmitted, sleep })
      controller.submit('s1', 'a message from the app')
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', text))
      expect(inject).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
      expect(onSubmitted).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('waits for an engine to draw its composer, as for the lease, and types once it is there', async () => {
      // A message sent while the engine starts: its pane holds nothing yet.
      const time = { at: 0, now: () => time.at, sleep: vi.fn(async (ms: number) => { time.at += ms }) }
      const onError = vi.fn(), onSubmitted = vi.fn()
      const inject = vi.fn<() => Promise<TerminalActionResult>>().mockResolvedValueOnce(held('prompt_hidden'))
        .mockResolvedValueOnce(held('screen_unreadable')).mockResolvedValue({ state: 'succeeded', dispatch: 'executed' })
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('codex'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, onSubmitted, now: time.now, sleep: time.sleep })
      controller.submit('s1', 'sent while it starts')
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('s1', 'sent while it starts'))
      expect(inject).toHaveBeenCalledTimes(3)
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    // Claude Code's and Codex's readers run in a process of their own, started on demand: Claude Code's took 26 s on a Mac at load
    // 40 (2026-11-10). A message sent within a second of the agent's start waited the lease's 15 s for a screen nobody could read,
    // and was lost with an error. Now it waits for the reader, bounded, says so once, and is typed once.
    // The person hears of the wait; a team delivery is automatic, and its mailbox hears how it ends.
    it.each([[undefined, 'a person\'s message', 1], ['team:service:messages:A', 'a delivery', 0]] as const)(
      'waits for its engine\'s reader to start, says so, and types it once it is up (%s, %s)', async (deliveryId, _what, said) => {
        let up = false
        let started: (ok: boolean) => void = () => {}
        const time = { at: 0, now: () => time.at, sleep: vi.fn(async (ms: number) => { time.at += ms }) }
        const onError = vi.fn(), onSubmitted = vi.fn(), onWaiting = vi.fn()
        const engineStarting = vi.fn(() => up ? null : new Promise<boolean>(resolve => { started = resolve }))
        const inject = vi.fn(async (): Promise<TerminalActionResult> => up ? { state: 'succeeded', dispatch: 'executed' } : held('screen_unreadable'))
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
          validateRuntime: async () => true, inject, injectTeam: inject, beforeTeamWrite: async () => null, sendKey: async () => true, onError, onSubmitted,
          onWaiting, engineStarting, now: time.now, sleep: time.sleep })
        controller.submit('s1', 'sent within a second of its start', deliveryId)
        await vi.waitFor(() => expect(engineStarting).toHaveBeenCalled())
        expect(inject).not.toHaveBeenCalled()
        // 26 s later, as measured: the reader is up.
        time.at += 26_000
        up = true
        started(true)
        await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(1))
        if (!deliveryId) await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('s1', 'sent within a second of its start'))
        expect(onError).not.toHaveBeenCalled()
        expect(onWaiting.mock.calls).toEqual(said ? [['s1', 'engine_starting']] : [])
        controller.forget('s1')
      })

    it('types nothing when the agent was closed, or its process ended, while its reader started', async () => {
      for (const ending of ['closed', 'ended'] as const) {
        let started: (ok: boolean) => void = () => {}
        let alive = true
        const onError = vi.fn()
        const inject = vi.fn(async (): Promise<TerminalActionResult> => ({ state: 'succeeded', dispatch: 'executed' }))
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
          validateRuntime: async () => alive, inject, sendKey: async () => true, onError, onWaiting: vi.fn(),
          engineStarting: () => new Promise<boolean>(resolve => { started = resolve }) })
        controller.submit('s1', 'sent as it started')
        await vi.waitFor(() => expect(inject).not.toHaveBeenCalled())
        await new Promise(resolve => setTimeout(resolve, 0))
        if (ending === 'closed') controller.forget('s1')
        else alive = false
        started(true)
        await new Promise(resolve => setTimeout(resolve, 0))
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(inject, ending).not.toHaveBeenCalled()
        if (ending === 'ended') expect(onError).toHaveBeenCalledWith('s1', 'This agent process is no longer running.')
        controller.forget('s1')
      }
    })

    // The frame comes once: a window that connects meanwhile reads the wait off the agent's row (standard 9).
    it('says the agent waits for its engine while its reader starts, and nothing once it is up', async () => {
      let started: (ok: boolean) => void = () => {}
      const onSubmitted = vi.fn(), onWaitChanged = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
        validateRuntime: async () => true, inject: async () => ({ state: 'succeeded', dispatch: 'executed' }), sendKey: async () => true, onError: vi.fn(),
        onSubmitted, onWaiting: vi.fn(), onWaitChanged, injectTeam: async () => ({ state: 'succeeded', dispatch: 'executed' }), beforeTeamWrite: async () => null,
        engineStarting: () => new Promise<boolean>(resolve => { started = resolve }) })
      expect(controller.waitingFor('a1')).toBeNull()
      controller.submit('a1', 'sent as it started')
      await vi.waitFor(() => expect(controller.waitingFor('a1')).toBe('engine'))
      // Every window hears the change: once as the wait starts, once as it ends.
      expect(onWaitChanged.mock.calls).toEqual([['a1']])
      started(true)
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled())
      expect(controller.waitingFor('a1')).toBeNull()
      expect(onWaitChanged.mock.calls).toEqual([['a1'], ['a1']])
      controller.forget('a1')
      // A team delivery's wait is logged, not shown (no message_waiting), so not on the frame either.
      controller.submit('a2', 'from Agent Messages', 'team:service:messages:A')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(controller.waitingFor('a2')).toBeNull()
      started(true)
      controller.forget('a2')
    })

    it('ends the wait on the frame even when the wait itself fails', async () => {
      let failed: (error: Error) => void = () => {}
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
        validateRuntime: async () => true, inject: async () => ({ state: 'succeeded', dispatch: 'executed' }), sendKey: async () => true, onError: vi.fn(),
        onWaiting: vi.fn(), engineStarting: () => new Promise<boolean>((_, reject) => { failed = reject }) })
      controller.submit('a1', 'sent as it started')
      await vi.waitFor(() => expect(controller.waitingFor('a1')).toBe('engine'))
      failed(new Error('gone'))
      await vi.waitFor(() => expect(controller.waitingFor('a1')).toBeNull())
      controller.forget('a1')
    })

    it('says nothing of a wait when its engine\'s reader is up', async () => {
      const onWaiting = vi.fn(), onSubmitted = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
        validateRuntime: async () => true, inject: async () => ({ state: 'succeeded', dispatch: 'executed' }), sendKey: async () => true, onError: vi.fn(), onSubmitted,
        onWaiting, engineStarting: () => null })
      controller.submit('s1', 'typed at once')
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled())
      expect(onWaiting).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('refuses with the reason once the wait is over and the composer never came', async () => {
      const time = { at: 0, now: () => time.at, sleep: vi.fn(async (ms: number) => { time.at += ms }) }
      const onError = vi.fn()
      const inject = vi.fn(async () => held('prompt_hidden'))
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, now: time.now, sleep: time.sleep })
      controller.submit('s1', 'into a screen never seen')
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', 'Claude Code isn\'t showing its prompt; finish what\'s on its screen in its terminal, then send the message again.'))
      expect(time.at).toBeGreaterThanOrEqual(15_000)
      controller.forget('s1')
    })

    it('typed but its Enter withheld, as something opened: never pressed later, and the person told where the text is', async () => {
      const withheld: TerminalActionResult = { state: 'unknown', dispatch: 'possibly_executed', reason: 'enter_withheld:permission_open' }
      const onError = vi.fn(), onSubmitted = vi.fn(), sendKey = vi.fn(async () => true), onDelivery = vi.fn()
      vi.useFakeTimers()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject: async () => withheld, sendKey, onError, onSubmitted, onDelivery, beforeTeamWrite: async () => null })
      controller.submit('s1', 'a message from the app')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(onError).toHaveBeenCalledWith('s1', 'Not sent: Claude Code asked for permission first. Answer it, then press Enter in its terminal to send your message, or clear it there.')
      expect(onSubmitted).not.toHaveBeenCalled()
      expect(sendKey).not.toHaveBeenCalled()
      // With a receipt: refused with the reason; a team's, without telling a person.
      onError.mockClear()
      controller.submit('s1', 'from the device', 'd1')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'd1', state: 'rejected', reason: 'enter_withheld' })
      expect(onError).toHaveBeenCalledTimes(1)
      controller.submit('s1', 'a team turn', 'team:1')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'team:1', state: 'rejected', reason: 'enter_withheld' })
      expect(onError).toHaveBeenCalledTimes(1)
      expect(sendKey).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('rejects a message that wants a receipt with the reason, and says why', async () => {
      const onError = vi.fn(), onDelivery = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('codex'), validateRuntime: async () => true,
        inject: async () => held('permission_open'), sendKey: async () => true, onError, onDelivery })
      controller.submit('s1', 'a message from the device', 'd1')
      await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'd1', state: 'rejected', reason: 'permission_open' }))
      expect(onError).toHaveBeenCalledWith('s1', 'Codex is asking for permission. Answer it first, in the app or in its terminal, then send the message again.')
      controller.forget('s1')
    })

    it('rejects a team\'s turn with the reason, and tells no person: its team hears of it', async () => {
      const onError = vi.fn(), onDelivery = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        beforeTeamWrite: async () => null, inject: vi.fn(), injectTeam: async () => held('menu_open'), sendKey: async () => true, onError, onDelivery })
      controller.submit('s1', 'a team turn', 'team:1')
      await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'team:1', state: 'rejected', reason: 'menu_open' }))
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })
  })

  describe('a paste the control lease refuses before a byte is written', () => {
    const refused: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }
    const done: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
    /** A clock that moves only when the controller sleeps. */
    const clock = () => {
      let at = 0
      return { now: () => at, sleep: vi.fn(async (ms: number) => { at += ms }) }
    }

    it('waits for the lease — a resume whose new process is not confirmed yet — and then delivers, once', async () => {
      const time = clock(), onError = vi.fn(), onSubmitted = vi.fn()
      const inject = vi.fn<() => Promise<TerminalActionResult>>().mockResolvedValueOnce(refused).mockResolvedValueOnce(refused).mockResolvedValue(done)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, onSubmitted, ...time })
      controller.submit('s1', 'right after the resume')
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('s1', 'right after the resume'))
      expect(inject).toHaveBeenCalledTimes(3)
      expect(time.sleep).toHaveBeenCalledWith(250)
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('gives up at fifteen seconds, says the message was not delivered, and wrote nothing', async () => {
      const time = clock(), onError = vi.fn()
      const inject = vi.fn(async () => refused)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, ...time })
      controller.submit('s1', 'never leased')
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', 'The message could not be delivered to the agent.'))
      expect(time.now()).toBeGreaterThanOrEqual(15_000)
      expect(inject.mock.calls.length).toBe(61)
      controller.forget('s1')
    })

    it('stops waiting when the agent goes, and never waits on any other refusal', async () => {
      const time = clock(), onError = vi.fn()
      let present = true
      const inject = vi.fn(async () => { present = false; return refused })
      const gone = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => (present ? session('claude') : undefined), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, ...time })
      gone.submit('s1', 'to an agent that left')
      await vi.waitFor(() => expect(onError).toHaveBeenCalled())
      expect(inject).toHaveBeenCalledTimes(1)

      const other = vi.fn(async (): Promise<TerminalActionResult> => ({ state: 'failed', dispatch: 'not_started', reason: 'terminal agent is unavailable' }))
      const elsewhere = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject: other, sendKey: async () => true, onError: vi.fn(), ...time })
      elsewhere.submit('s1', 'to an agent with no terminal')
      await vi.waitFor(() => expect(other).toHaveBeenCalledTimes(1))
      expect(time.sleep).toHaveBeenCalledTimes(1)
      elsewhere.forget('s1')
    })

    it.each([
      { state: 'unknown', dispatch: 'possibly_executed', reason: TERMINAL_LEASE_REFUSED },
      { state: 'failed', dispatch: 'rejected', reason: TERMINAL_LEASE_REFUSED },
    ] satisfies TerminalActionResult[])('never writes again a paste the lease changed under once it was sent ($dispatch)', async (sent) => {
      const time = clock(), onError = vi.fn()
      const inject = vi.fn(async (): Promise<TerminalActionResult> => sent)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError, ...time })
      controller.submit('s1', 'typed while the engine changed')
      await vi.waitFor(() => expect(inject).toHaveBeenCalledOnce())
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(inject).toHaveBeenCalledOnce()
      expect(time.sleep).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('waits the same way for a message that wants a receipt, until it is cancelled', async () => {
      const time = clock(), onDelivery = vi.fn()
      const inject = vi.fn<() => Promise<TerminalActionResult>>().mockResolvedValueOnce(refused).mockResolvedValue(done)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('codex'), validateRuntime: async () => true,
        inject, sendKey: async () => true, onError: vi.fn(), onDelivery, ...time })
      controller.submit('s1', 'with a receipt', 'delivery-1')
      await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(2))
      controller.forget('s1')

      const cancelled = vi.fn(async () => refused)
      let cancel: () => void = () => {}
      const waiting = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('codex'), validateRuntime: async () => true,
        inject: cancelled, sendKey: async () => true, onError: vi.fn(), onDelivery,
        now: time.now, sleep: async (ms) => { time.sleep(ms); cancel() } })
      cancel = () => waiting.forget('s1')
      waiting.submit('s1', 'cancelled while waiting', 'delivery-2')
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(cancelled).toHaveBeenCalledTimes(1)
    })
  })


  it.each(['team_waiting_draft', 'team_waiting_user', 'team_waiting_idle'])('team input preserves the composer on %s', async reason => {
    const inject = vi.fn(async () => true), sendKey = vi.fn(async () => true), onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('cursor'), validateRuntime: async () => true,
      inject, sendKey, onError: vi.fn(), onDelivery, beforeTeamWrite: async () => reason })
    controller.submit('s1', 'peer question', 'team:fixture')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'rejected', reason })))
    expect(inject).not.toHaveBeenCalled()
    expect(sendKey).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('rechecks a queued team message at the actual write boundary', async () => {
    const beforeTeamWrite = vi.fn(async () => 'team_waiting_draft'), inject = vi.fn(async () => true), onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('commandcode'), validateRuntime: async () => true,
      inject, sendKey: async () => true, onError: vi.fn(), onDelivery, beforeTeamWrite })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'peer question', 'team:fixture')
    expect(beforeTeamWrite).not.toHaveBeenCalled()
    controller.onTurnEnded('s1')
    await vi.waitFor(() => expect(beforeTeamWrite).toHaveBeenCalledOnce())
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('never retries Enter for an automatic team message with uncertain acceptance', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true), onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(), validateRuntime: async () => true,
      inject: async () => true, sendKey, onError: vi.fn(), onDelivery, beforeTeamWrite: async () => null })
    controller.submit('s1', 'peer question', 'team:fixture')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'unknown' }))
    expect(sendKey).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('requeues a team notice when a draft appears while waiting for the terminal writer', async () => {
    const inject = vi.fn(async () => true), onError = vi.fn(), onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(), validateRuntime: async () => true,
      beforeTeamWrite: async () => null, inject,
      injectTeam: async () => ({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_draft' }),
      sendKey: async () => true, onError, onDelivery })
    controller.submit('s1', 'peer question', 'team:fixture')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'rejected', reason: 'team_waiting_draft' })))
    expect(inject).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it.each([
    { engine: 'claude', observed: '\n\n<pasted_content id="04e3">\npeer question\n</pasted_content id="04e3">\n', state: 'started' },
    { engine: 'claude', observed: 'extra user instructions\n<pasted_content id="04e3">\npeer question\n</pasted_content id="04e3">', state: 'unknown' },
    { engine: 'claude', observed: '<pasted_content id="04e3">\npeer question\n</pasted_content id="ffff">', state: 'unknown' },
    { engine: 'claude', observed: '<pasted_content id="04e3">\na different question\n</pasted_content id="04e3">', state: 'unknown' },
    { engine: 'codex', observed: '<pasted_content id="04e3">\npeer question\n</pasted_content id="04e3">', state: 'unknown' },
  ] as const)('attributes native paste evidence only to the exact $engine message: $state', async ({ engine, observed, state }) => {
    const inject = vi.fn(async () => true), sendKey = vi.fn(async () => true), onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(engine), validateRuntime: async () => true,
      inject, sendKey, onError: vi.fn(), onDelivery, beforeTeamWrite: async () => null })
    controller.submit('s1', 'peer question', 'team:fixture')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'delivered' })))
    controller.onTurnStarted('s1', observed)
    // The engine reads its own record in its worker: the receipt follows that reading.
    await vi.waitFor(() => expect(onDelivery).toHaveBeenLastCalledWith(expect.objectContaining({ state })))
    expect(inject).toHaveBeenCalledOnce()
    expect(sendKey).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('types into a busy Codex pane at once — the TUI queues the follow-up, not the daemon', async () => {
    // A voice command spoken while a Codex task ran used to sit in this controller's queue, invisible,
    // until the task ended. Codex queues composer input itself, so the daemon types straight away.
    const injected: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'), validateRuntime: async () => true,
      inject: async (_pane, content) => { injected.push(content); return true },
      sendKey: async () => true, onError: vi.fn(),
      // The prompt left the composer (Codex took it as a follow-up); no turn_started until the running
      // turn ends.
      capture: async () => '› working…\n',
    })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'second')
    await vi.waitFor(() => expect(injected).toEqual(['second']))
    controller.submit('s1', 'third')
    await vi.waitFor(() => expect(injected).toEqual(['second', 'third']))
    controller.onTurnEnded('s1')
    controller.onTurnStarted('s1', 'second')
    expect(injected).toEqual(['second', 'third'])
    controller.forget('s1')
  })

  it('queues Command Code prompts while busy and drains exactly one after turn end', async () => {
    const injected: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'), validateRuntime: async () => true,
      inject: async (_pane, content) => { injected.push(content); return true },
      sendKey: async () => true, onError: vi.fn(),
    })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'second')
    controller.submit('s1', 'third')
    expect(injected).toEqual([])
    controller.onTurnEnded('s1')
    await vi.waitFor(() => expect(injected).toEqual(['second']))
    controller.onTurnStarted('s1', 'second')
    controller.onTurnEnded('s1')
    await vi.waitFor(() => expect(injected).toEqual(['second', 'third']))
    controller.forget('s1')
  })

  it('clears the echoed prompt from the Cursor composer once the turn starts', async () => {
    const sendKey = vi.fn(async (_pane: string, _key: string) => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'), validateRuntime: async () => true,
      inject: async () => true, sendKey,
      capture: async () => '⠰ Working\n\n→ hello\nAuto',   // the submitted prompt is still on screen
      onError: vi.fn(),
    })

    controller.onTurnStarted('s1', 'hello')
    await vi.waitFor(() => expect(sendKey.mock.calls.filter(([, k]) => k === 'C-u')).toHaveLength(1))
    controller.forget('s1')
  })

  it('leaves a fresh terminal draft alone when the Cursor composer no longer echoes our prompt', async () => {
    const sendKey = vi.fn(async (_pane: string, _key: string) => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'), validateRuntime: async () => true,
      inject: async () => true, sendKey,
      capture: async () => '⠰ Working\n\n→ something the user just typed\nAuto',
      onError: vi.fn(),
    })

    controller.onTurnStarted('s1', 'hello')
    await new Promise((r) => setTimeout(r, 20))
    expect(sendKey.mock.calls.filter(([, k]) => k === 'C-u')).toHaveLength(0)
    controller.forget('s1')
  })

  it('retries Enter without reinjecting the prompt body', async () => {
    vi.useFakeTimers()
    const inject = vi.fn(async () => true)
    const sendKey = vi.fn(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true, inject, sendKey, onError: vi.fn(),
    })
    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(3_100)
    expect(inject).toHaveBeenCalledTimes(1)
    expect(sendKey).toHaveBeenCalledTimes(2)
    controller.forget('s1')
  })

  it('waits longer before retrying Claude submit verification', async () => {
    vi.useFakeTimers()
    const inject = vi.fn(async () => true)
    const sendKey = vi.fn(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true, inject, sendKey, onError: vi.fn(),
    })
    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(2_900)
    expect(sendKey).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(sendKey).toHaveBeenCalledTimes(1)
    controller.forget('s1')
  })

  // Its box is read right before the retry: a turn of the message begun in that moment took it, and an Enter then would go to that turn.
  it('presses no Enter for a message whose own turn starts while its screen is read', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true), onError = vi.fn()
    let reads = 0
    const controller = new SessionInputController({ submission: inlineSubmission,
      readScreen: async (...args) => { if (++reads === 1) controller.onTurnStarted('s1', 'hello'); return readInlineScreen(...args) },
      getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey,
      capture: async () => claudeBox('hello'), onError,
    })
    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toBe(1)
    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  // Its process is there still, which is asked before each Enter: the row alone gone for a moment gives no message up.
  it('presses the Enter a message in its box waits for, its row gone for a moment as the box is read', async () => {
    vi.useFakeTimers()
    let present = true, typed = false, box = 'hello'
    const sendKey = vi.fn(async () => { box = ''; present = true; return true }), onError = vi.fn()
    const controller = new SessionInputController({ submission: inlineSubmission, readScreen: readInlineScreen,
      getSession: () => present ? session('claude') : undefined, validateRuntime: async () => { present = !typed; return true },
      inject: async () => { typed = true; return true }, sendKey, capture: async () => claudeBox(box), onError,
    })
    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(sendKey).toHaveBeenCalledTimes(1)
    expect(present).toBe(true)
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('does not retry Enter for Cursor after the TUI is already working', async () => {
    vi.useFakeTimers()
    const inject = vi.fn(async () => true)
    const sendKey = vi.fn(async (_pane: string, _key: string) => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'),
      validateRuntime: async () => true,
      inject,
      sendKey,
      capture: async () => '⠰ Working\n\n→ hello\nAuto',
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(5_100)

    expect(inject).toHaveBeenCalledTimes(1)
    // Assert on ENTER specifically, not on the total key count: a Cursor injection may send a C-u first to
    // clear the last prompt's echo, and that is not a retry.
    expect(sendKey.mock.calls.filter(([, key]) => key === 'Enter')).toHaveLength(0)
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('retries Enter for Cursor only while the exact draft remains in an idle composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async (_pane: string, _key: string) => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => '→ hello\n\nAuto',
      onError: vi.fn(),
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600)

    // One retry ENTER. A C-u that clears the last prompt's echo before a Cursor paste is not counted here.
    expect(sendKey.mock.calls.filter(([, key]) => key === 'Enter')).toHaveLength(1)
    controller.forget('s1')
  })

  it('waits for the Cursor composer to settle before draining the next prompt', async () => {
    vi.useFakeTimers()
    const injected: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'),
      validateRuntime: async () => true,
      inject: async (_pane, content) => { injected.push(content); return true },
      sendKey: async () => true,
      onError: vi.fn(),
    })

    controller.onTurnStarted('s1', 'first')
    controller.onTurnEnded('s1')
    controller.submit('s1', 'second')
    await vi.advanceTimersByTimeAsync(700)
    expect(injected).toEqual([])
    await vi.advanceTimersByTimeAsync(100)
    expect(injected).toEqual(['second'])
    controller.forget('s1')
  })

  it('does not error or press Enter for Claude once the prompt has left the composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => claudeBox('', '✻ Working (esc to interrupt)\n\n'),
      onError,
    })

    controller.submit('s1', 'hello')
    // Past the old five-observation cutoff and both blind Enter retries.
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('accepts a Command Code prompt the moment its pane says the agent is working', async () => {
    // Command Code writes the user line to its transcript only after the model finishes thinking — 30s on
    // a real task — so waiting for turn_started declared "the agent did not accept this message" while the
    // terminal plainly showed the message accepted and the work under way.
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      // Its real pane: the composer back to its placeholder, the turn running above it.
      capture: async () => '❯ build me a game\n✧ Sculpting…  esc to interrupt • 59s\n────\n❯ Ask your question...',
      onError,
    })

    controller.submit('s1', 'build me a game')
    await vi.advanceTimersByTimeAsync(6_100 * 6)

    expect(onError).not.toHaveBeenCalled()
    expect(sendKey).not.toHaveBeenCalled()   // and no stray Enter into a live composer
    controller.forget('s1')
  })

  it('leaves a fresh Claude draft alone while a submitted voice message waits for background agents', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const capture = vi.fn(async () => '❯ What are you working on?\n✻ Waiting for 4 background agents to finish\n────\n❯ a different draft I am still writing\n────')
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async () => true, sendKey, capture, onError,
    })
    controller.submit('s1', 'What are you working on?')
    await vi.advanceTimersByTimeAsync(30_000)
    const observations = capture.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(capture).toHaveBeenCalledTimes(observations) // no permanent polling while Claude waits
    expect(sendKey).not.toHaveBeenCalled() // never submits the unrelated draft
    expect(onError).not.toHaveBeenCalled()
    controller.onTurnStarted('s1', 'What are you working on?')
    controller.onTurnEnded('s1')
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  describe('a dialog over the composer when the turn has not been seen to start', () => {
    // Recorded on Claude Code 2.1.232: the message was taken, and its turn stopped at a Bash approval.
    // Above the prompt, the transcript's echo of the message, which used to read as an unsent draft.
    const screen = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'permission-claude.txt'), 'utf8')
    const message = 'Run this exact command with Bash, nothing else: curl -s https://api.coingecko.com/api/v3/simple/price?ids=bitcoin'

    it('never presses Enter into a permission prompt, and takes it as the message accepted', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn(), onDelivery = vi.fn()
      let pasted = false
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('claude'), validateRuntime: async () => true, onDelivery,
        inject: async () => { pasted = true; return true }, sendKey, capture: async () => pasted ? screen : '❯ ', onError,
      })
      controller.submit('s1', message)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError.mock.calls).toEqual([])
      controller.forget('s1')
    })

    it('reports a delivery with a receipt as unknown, still without an Enter', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn(), onDelivery = vi.fn()
      let pasted = false
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('claude'), validateRuntime: async () => true, onDelivery,
        inject: async () => { pasted = true; return true }, sendKey, capture: async () => pasted ? screen : '❯ ', onError,
      })
      controller.submit('s1', message, 'delivery-1')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'dispatch_ambiguous' })
      controller.forget('s1')
    })

    it('never presses Enter into a menu either, and says the delivery could not be confirmed', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn()
      // Codex browsing its transcript (0.160): Enter would rewind the conversation to the prompt in view.
      const browsing = `› ${message}\n\n  Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ↵ rewind · esc back\n`
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true,
        inject: async () => true, sendKey, capture: async () => browsing, onError,
      })
      controller.submit('s1', message)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
      controller.forget('s1')
    })
  })

  it('reports uncertainty without blindly pressing Enter when the terminal shows no composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async () => true, sendKey, capture: async () => 'Sign in required', onError,
    })
    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('retries Enter then errors for Claude while the prompt stays in the composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => claudeBox('hello'),
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(3_100 * 3)

    expect(sendKey).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
    controller.forget('s1')
  })

  describe('OpenClaw confirmation window', () => {
    const openclawController = () => {
      const sendKey = vi.fn(async () => true)
      const onError = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('openclaw'),
        validateRuntime: async () => true,
        inject: async () => true,
        sendKey,
        capture: async () => null,
        onError,
      })
      return { controller, sendKey, onError }
    }

    it('an OpenClaw message waits 30 s for its user row before it is given up', async () => {
      vi.useFakeTimers()
      const { controller, sendKey, onError } = openclawController()

      controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(29_900)
      expect(sendKey).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
      controller.forget('s1')
    })

    it('a user row 25 s after the paste confirms an OpenClaw message', async () => {
      vi.useFakeTimers()
      const { controller, onError } = openclawController()

      controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(25_000)
      controller.onTurnStarted('s1', 'hello')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    /** An OpenClaw screen as its TUI draws it (engines/openclaw/__fixtures__), its input box holding [box]. */
    const openclawScreen = (name: string, box: string) => {
      const lines = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', 'openclaw', '__fixtures__', name), 'utf8').split('\n')
      const rules = lines.flatMap((line, at) => (/^─+$/.test(line) ? [at] : []))
      return [...lines.slice(0, rules.at(-2)! + 1), box, ...lines.slice(rules.at(-1)!)].join('\n')
    }
    const readyPane = (box = '') => openclawScreen('screen-plain.txt', box)
    const startingPane = (box = '') => openclawScreen('screen-starting-up.txt', box)
    const paneController = (pane: () => string | null) => {
      const inject = vi.fn(async (_id: string, _text: string) => true)
      const injectCommand = vi.fn(async (_id: string, _line: string) => true)
      const sendKey = vi.fn(async (_id: string, _key: string) => true)
      const onError = vi.fn()
      const onWaitChanged = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('openclaw'),
        validateRuntime: async () => true,
        inject, injectCommand, sendKey, capture: async () => pane(), onError, onWaitChanged,
      })
      return { controller, inject, injectCommand, sendKey, onError, onWaitChanged }
    }

    it('a message OpenClaw put back in its box while it started up is sent with one Enter at the first ready read', async () => {
      vi.useFakeTimers()
      let pane = startingPane('Say hello')
      const { controller, inject, sendKey, onError } = paneController(() => pane)

      controller.submit('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(sendKey).not.toHaveBeenCalled()
      pane = readyPane('Say hello')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(sendKey.mock.calls).toEqual([['h1', 'Enter', expect.any(Function)]])
      pane = readyPane()
      await vi.advanceTimersByTimeAsync(5_000)
      controller.onTurnStarted('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sendKey).toHaveBeenCalledTimes(1)
      expect(inject).toHaveBeenCalledTimes(1)
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    // At tmux's default 80x24 the box shows 7 lines (pi-tui's editor: 30% of the rows, at least 5): a long message
    // OpenClaw refused and put back, its cursor at the end, shows its last lines under `↑ 1 more`.
    const longMessage = 'Read the build log in ci/last-run.txt and find the first test that failed. Explain in two sentences why it '
      + 'failed, quoting the assertion message exactly as the log prints it. Then open the test file, find the code under '
      + 'test, and propose the smallest change to the code (not the test) that would make the assertion pass. Do not edit '
      + 'any file yet: list the change as a unified diff, say which other tests call the same function, and say whether any '
      + 'of them would change their result. Finish with one line that starts with VERDICT: and names the file you would change.'
    const scrolled = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', 'openclaw', '__fixtures__', 'screen-box-scrolled.txt'), 'utf8')

    it('a long message OpenClaw put back in a box that shows only its end is sent with one Enter', async () => {
      vi.useFakeTimers()
      const message = longMessage
      const { controller, sendKey, onError } = paneController(() => scrolled)

      controller.submit('s1', message)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sendKey.mock.calls).toEqual([['h1', 'Enter', expect.any(Function)]])
      controller.onTurnStarted('s1', message)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sendKey).toHaveBeenCalledTimes(1)
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    it('no Enter on a ready OpenClaw pane whose box holds other text: each window counts', async () => {
      vi.useFakeTimers()
      const { controller, sendKey, onError } = paneController(() => readyPane('my own words'))

      controller.submit('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(29_900)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
      controller.forget('s1')
    })

    it('no Enter on a ready OpenClaw pane with an empty box, which sent the message: each window counts', async () => {
      vi.useFakeTimers()
      const { controller, sendKey, onError } = paneController(() => readyPane())

      controller.submit('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(29_900)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
      controller.forget('s1')
    })

    it('an OpenClaw message whose pane cannot send waits, uncounted, 3 minutes from the paste, then is given up', async () => {
      vi.useFakeTimers()
      const { controller, sendKey, onError } = paneController(() => startingPane('Say hello'))

      controller.submit('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(179_900)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
      controller.forget('s1')
    })

    // "Refused", its text would be back in the app too, and sent a second time (#6057).
    it.each<[string, () => string | null, string, string]>([
      ['still in its box', () => readyPane('Say hello'), 'in_prompt', 'Your message still waits in OpenClaw\'s prompt. Press Enter in its terminal to send it, or clear it there.'],
      ['still in its box, on a pane that cannot send', () => startingPane('Say hello'), 'in_prompt', 'Your message still waits in OpenClaw\'s prompt. Press Enter in its terminal to send it, or clear it there.'],
      ['its box empty', () => readyPane(), 'unknown', 'The message delivery could not be confirmed. Check the agent before trying again.'],
      ['its box holding other text', () => readyPane('my own words'), 'unknown', 'The message delivery could not be confirmed. Check the agent before trying again.'],
      ['its pane not read', () => null, 'unknown', 'The message delivery could not be confirmed. Check the agent before trying again.'],
    ])('an OpenClaw message given up is never told as refused: %s', async (_, pane, state, words) => {
      vi.useFakeTimers()
      const { controller, onError } = paneController(pane), { told, counted, receipt } = appMessage()

      controller.submit('s1', 'Say hello', undefined, receipt)
      await vi.advanceTimersByTimeAsync(181_000)
      expect(told).toEqual([[state, words]])
      expect(counted).toEqual(['not_submitted'])
      expect(onError.mock.calls).toEqual([['s1', 'The agent did not accept the message. Please try again.']])
      controller.forget('s1')
    })

    it('a first task is never given up: it waits, said to the frame, until its user row confirms it', async () => {
      vi.useFakeTimers()
      let pane = startingPane()
      const { controller, sendKey, onError, onWaitChanged } = paneController(() => pane)

      expect(controller.firstTaskWaiting('s1')).toBe(false)
      controller.expectFirstTask('s1')
      controller.submitFirstTask('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      pane = readyPane()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(onError).not.toHaveBeenCalled()
      expect(sendKey).not.toHaveBeenCalled()
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      expect(onWaitChanged.mock.calls).toEqual([['s1']])
      controller.onTurnStarted('s1', 'Say hello')
      expect(controller.firstTaskWaiting('s1')).toBe(false)
      expect(onWaitChanged.mock.calls).toEqual([['s1'], ['s1']])
      controller.forget('s1')
      expect(onWaitChanged).toHaveBeenCalledTimes(2)
    })

    it('a first task on a pane it cannot read gets the two Enters any message does, and waits until it is forgotten', async () => {
      vi.useFakeTimers()
      const { controller, sendKey, onError, onWaitChanged } = paneController(() => null)

      controller.expectFirstTask('s1')
      controller.submitFirstTask('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(sendKey).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      controller.forget('s1')
      expect(controller.firstTaskWaiting('s1')).toBe(false)
      expect(onWaitChanged.mock.calls).toEqual([['s1'], ['s1']])
    })

    // Found end to end (e2e/openclawShow.e2e.ts rows 3 and 6): the task left its row before it was typed, and until its
    // paste was done, about 350 ms, the agent read idle with no ask.
    it('a first task waits from when it is expected: before it is submitted, while it is pasted, and after', async () => {
      let paste!: (done: boolean) => void
      const { controller, inject } = paneController(() => readyPane())
      inject.mockImplementationOnce(() => new Promise<boolean>((done) => { paste = done }))

      controller.expectFirstTask('s1')
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      controller.submitFirstTask('s1', 'Say hello')
      await vi.waitFor(() => expect(inject).toHaveBeenCalled())
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      paste(true)
      await vi.waitFor(() => expect(controller.awaitingConfirmation('s1')).toBe(true))
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      controller.onTurnStarted('s1', 'Say hello')
      expect(controller.firstTaskWaiting('s1')).toBe(false)
      controller.forget('s1')
    })

    // Off its row once handed over, a first task lost to a paste that failed left the agent idle with no ask for good. It
    // waits: a turn that takes it ends the wait, and if none does the binding pass's bound fails the launch where every
    // verb shows it (core/agents/bind.ts).
    it('a first task still waits after a paste that failed, until a turn takes it', async () => {
      vi.useFakeTimers()
      const { controller, inject, onError } = paneController(() => readyPane())
      inject.mockResolvedValueOnce(false)

      controller.expectFirstTask('s1')
      controller.submitFirstTask('s1', 'Say hello')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(onError).toHaveBeenCalled()
      expect(controller.firstTaskWaiting('s1')).toBe(true)
      controller.onTurnStarted('s1', 'Say hello')
      expect(controller.firstTaskWaiting('s1')).toBe(false)
      controller.forget('s1')
    })

    // Found in review: a first task whose paste may have gone through was given up at its first window, never sent if
    // OpenClaw had refused it into its box. Its pane says which it was.
    describe('a first task whose paste may have gone through', () => {
      const maybe = { state: 'unknown', dispatch: 'possibly_executed', reason: 'response was lost' } as const

      it('is sent with one Enter when its box holds it', async () => {
        vi.useFakeTimers()
        let pane = readyPane('Say hello')
        const { controller, inject, sendKey, onError } = paneController(() => pane)
        inject.mockResolvedValueOnce(maybe as never)

        controller.expectFirstTask('s1')
        controller.submitFirstTask('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(sendKey.mock.calls).toEqual([['h1', 'Enter', expect.any(Function)]])
        pane = readyPane()
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(sendKey).toHaveBeenCalledTimes(1)
        expect(onError).not.toHaveBeenCalled()
        expect(controller.awaitingConfirmation('s1')).toBe(true)
        controller.onTurnStarted('s1', 'Say hello')
        expect(controller.firstTaskWaiting('s1')).toBe(false)
        controller.forget('s1')
      })

      it.each([
        ['its box is empty', readyPane()],
        ['its pane cannot be read', null],
      ])('waits, with no Enter, while %s', async (_, pane) => {
        vi.useFakeTimers()
        const { controller, inject, sendKey, onError } = paneController(() => pane)
        inject.mockResolvedValueOnce(maybe as never)

        controller.expectFirstTask('s1')
        controller.submitFirstTask('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(sendKey).not.toHaveBeenCalled()
        expect(onError).not.toHaveBeenCalled()
        expect(controller.awaitingConfirmation('s1')).toBe(true)
        expect(controller.firstTaskWaiting('s1')).toBe(true)
        controller.forget('s1')
      })
    })

    it('a first task the person stops before a turn takes it waits no more', async () => {
      const { controller } = paneController(() => readyPane())

      controller.expectFirstTask('s1')
      controller.submitFirstTask('s1', 'Say hello')
      await vi.waitFor(() => expect(controller.awaitingConfirmation('s1')).toBe(true))
      expect(await controller.cancelConfirmed('s1')).toBe(true)
      expect(controller.firstTaskWaiting('s1')).toBe(false)
      controller.forget('s1')
    })

    it('types an OpenClaw command only while nothing is pending for its pane, as a command, not a message', async () => {
      const { controller, inject, injectCommand } = paneController(() => readyPane())
      const command = '/session agent:main:plain'

      controller.submit('s1', 'Say hello')
      await vi.waitFor(() => expect(controller.awaitingConfirmation('s1')).toBe(true))
      expect(await controller.typeCommand('s1', command)).toBe('refused')
      controller.onTurnStarted('s1', 'Say hello')
      expect(await controller.typeCommand('s1', command)).toBe('refused')
      controller.onTurnEnded('s1')
      expect(await controller.typeCommand('s1', command)).toBe('typed')
      expect(inject).toHaveBeenCalledExactlyOnceWith('h1', 'Say hello', undefined, expect.any(Object), undefined)
      expect(injectCommand).toHaveBeenCalledExactlyOnceWith('h1', command, expect.any(Function))
      controller.forget('s1')
    })

    it.each([
      ['refused', 'nothing was written', () => Promise.resolve({ state: 'failed', dispatch: 'not_started', reason: 'lease' })],
      ['unsure', 'the pane may have taken some', () => Promise.resolve({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timeout' })],
      ['unsure', 'the terminal does not say', () => Promise.resolve(false)],
      ['unsure', 'the write failed', () => Promise.reject(new Error('pane gone'))],
    ] as const)('answers %s for a command when %s', async (answer, _, write) => {
      const { controller, injectCommand } = paneController(() => readyPane())
      injectCommand.mockImplementationOnce(write as never)
      expect(await controller.typeCommand('s1', '/session agent:main:plain')).toBe(answer)
      expect(controller.controlHeld('s1')).toBe(false)
      controller.forget('s1')
    })

    it('types no command into a pane it was given no way to type one into', async () => {
      const inject = vi.fn(async () => true)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('openclaw'), validateRuntime: async () => true, inject, sendKey: async () => true, onError: vi.fn() })

      expect(await controller.typeCommand('s1', '/session agent:main:plain')).toBe('refused')
      expect(inject).not.toHaveBeenCalled()
      expect(controller.controlHeld('s1')).toBe(false)
    })

    // Found in review: an Enter retry of a message with no delivery id checked only the agent's process once it answered,
    // so a retry that answered after the agent was forgotten still pressed Enter into its pane.
    describe('an Enter retry the agent is forgotten during', () => {
      const retrying = () => {
        const validateRuntime = vi.fn(async () => true)
        const sendKey = vi.fn(async (_id: string, _key: string) => true)
        const capture = vi.fn(async () => null)
        const onError = vi.fn()
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: () => session('openclaw'), validateRuntime, inject: async () => true, sendKey, capture, onError })
        return { controller, validateRuntime, sendKey, capture, onError }
      }

      it.each([true, false])('presses nothing and says nothing when its process check answers %s after', async (alive) => {
        vi.useFakeTimers()
        const { controller, validateRuntime, sendKey, onError } = retrying()

        controller.submit('s1', 'hello')
        let answer!: (alive: boolean) => void
        validateRuntime.mockImplementationOnce(() => new Promise<boolean>((done) => { answer = done }))
        await vi.advanceTimersByTimeAsync(10_000)
        expect(validateRuntime).toHaveBeenCalledTimes(2)
        controller.forget('s1')
        answer(alive)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(sendKey).not.toHaveBeenCalled()
        expect(onError).not.toHaveBeenCalled()
      })

      it('reads the pane no more once the Enter it was pressing is done', async () => {
        vi.useFakeTimers()
        const { controller, validateRuntime, sendKey, capture } = retrying()
        let pressed!: (done: boolean) => void
        sendKey.mockImplementationOnce(() => new Promise<boolean>((done) => { pressed = done }))

        controller.submit('s1', 'hello')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(sendKey).toHaveBeenCalledTimes(1)
        controller.forget('s1')
        pressed(true)
        const reads = capture.mock.calls.length, checks = validateRuntime.mock.calls.length
        await vi.advanceTimersByTimeAsync(60_000)
        expect(capture).toHaveBeenCalledTimes(reads)
        expect(validateRuntime).toHaveBeenCalledTimes(checks)
        expect(sendKey).toHaveBeenCalledTimes(1)
      })
    })

    // Found in review: typed into a pane whose history had not loaded, a message was refused back into the input box,
    // where the binding pass's `/session` (typed only into an empty box) never ran; it was given up after 3 minutes and
    // stayed in the box under the next paste.
    describe('a message its OpenClaw pane cannot send yet', () => {
      const notReady: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: 'openclaw_not_ready' }
      /** A pane that types no message (core/input.ts reads it unable to send) until `canSend`, and its own command at once. */
      const waitingPane = () => {
        let ready = false
        let commandDone: (() => void) | null = null
        const typed: string[] = []
        const inject = vi.fn(async (_id: string, text: string): Promise<boolean | TerminalActionResult> => {
          if (!ready) return notReady
          typed.push(text)
          return true
        })
        const injectCommand = vi.fn(async (_id: string, line: string) => {
          typed.push(line)
          await new Promise<void>((done) => { commandDone = done })
          return true
        })
        const onError = vi.fn()
        const onDelivery = vi.fn()
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: () => session('openclaw'),
          validateRuntime: async () => true,
          inject, injectCommand, sendKey: vi.fn(async () => true), capture: async () => readyPane(), onError, onDelivery,
        })
        return { controller, inject, onError, onDelivery, typed, canSend: () => { ready = true }, finishCommand: () => commandDone?.() }
      }

      it('is typed once its pane can send, and not before', async () => {
        vi.useFakeTimers()
        const { controller, typed, onError, canSend } = waitingPane()

        controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(60_000)
        expect(typed).toEqual([])
        expect(controller.awaitingConfirmation('s1')).toBe(false)
        canSend()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(typed).toEqual(['Say hello'])
        expect(controller.awaitingConfirmation('s1')).toBe(true)
        expect(onError).not.toHaveBeenCalled()
        controller.forget('s1')
      })

      // Found in review: the binding pass types `/session` only while a message of Harness's waits on the agent, and a
      // message waiting here, untyped, awaits no confirmation: nothing let its pane send it.
      // Found in review: read again each second, the wait read false while the pane was read, and the binding pass, which
      // reads it once a pass, let go of its hold on the person's text and set it again a pass later.
      it('says it waits for its pane through each read of it, and owns the box only while one could type into it', async () => {
        vi.useFakeTimers()
        const { controller, inject } = waitingPane()
        const write = inject.getMockImplementation()!
        const during: Array<[boolean, boolean]> = []
        inject.mockImplementation(async (id, text) => {
          during.push([controller.waitsForPane('s1'), controller.ownsBox('s1', 'my own words', { above: 0, below: 0 })])
          return write(id, text)
        })

        controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(3_500)
        expect(during).toEqual([[false, true], [true, true], [true, true], [true, true]])
        expect(controller.ownsBox('s1', 'my own words', { above: 0, below: 0 })).toBe(false)
        controller.forget('s1')
      })

      it('says it waits for its pane while it does, and no more once it is typed or given up', async () => {
        vi.useFakeTimers()
        const { controller, canSend } = waitingPane()

        expect(controller.waitsForPane('s1')).toBe(false)
        controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(5_000)
        expect(controller.waitsForPane('s1')).toBe(true)
        canSend()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(controller.waitsForPane('s1')).toBe(false)
        controller.forget('s1')

        const given = waitingPane()
        given.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(181_000)
        expect(given.onError).toHaveBeenCalled()
        expect(given.controller.waitsForPane('s1')).toBe(false)
        given.controller.forget('s1')
      })

      it.each([
        ['a person\'s message', undefined],
        ['a delivery', 'delivery-1'],
      ])('%s waits 3 minutes, then is given up, typed nowhere', async (_, deliveryId) => {
        vi.useFakeTimers()
        const { controller, inject, typed, onError, onDelivery } = waitingPane()

        controller.submit('s1', 'Say hello', deliveryId)
        await vi.advanceTimersByTimeAsync(179_000)
        expect(onError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        if (deliveryId) expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId, state: 'rejected', reason: 'not_submitted' })
        const tries = inject.mock.calls.length
        await vi.advanceTimersByTimeAsync(60_000)
        expect(inject).toHaveBeenCalledTimes(tries)
        expect(typed).toEqual([])
        controller.forget('s1')
      })

      it('a first task waits for it until the binding pass lets the task go', async () => {
        vi.useFakeTimers()
        const { controller, inject, typed, onError } = waitingPane()

        controller.expectFirstTask('s1')
        controller.submitFirstTask('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(onError).not.toHaveBeenCalled()
        expect(controller.firstTaskWaiting('s1')).toBe(true)
        controller.forget('s1')
        const tries = inject.mock.calls.length
        await vi.advanceTimersByTimeAsync(60_000)
        expect(inject).toHaveBeenCalledTimes(tries)
        expect(typed).toEqual([])
      })

      // Found in the fix review: handed over while a message waited for its pane, the task was chained behind that write
      // through the full-queue check, and the messages queued behind it filled the queue: it was refused, typed nowhere,
      // and every message waited behind a task that was gone.
      it('a first task handed over behind a message waiting for its pane is never refused for a full queue', async () => {
        vi.useFakeTimers()
        const { controller, typed, onError, canSend } = waitingPane()

        controller.submit('s1', 'Early')
        await vi.advanceTimersByTimeAsync(2_500)
        controller.expectFirstTask('s1')
        for (let i = 0; i < 8; i++) controller.submit('s1', `Later ${i}`)
        controller.submitFirstTask('s1', 'Say hello')
        canSend()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(typed).toEqual(['Say hello'])
        expect(onError).not.toHaveBeenCalled()
        controller.forget('s1')
      })

      it('nor is one whose turn to be typed comes while a Stop presses Ctrl-C: stopped, its row lets it go', async () => {
        vi.useFakeTimers()
        let pressed: (() => void) | null = null
        const typed: string[] = []
        const onError = vi.fn()
        const onFirstTaskTaken = vi.fn()
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: () => session('openclaw'),
          validateRuntime: async () => true,
          inject: vi.fn(async (_id: string, text: string): Promise<boolean | TerminalActionResult> => {
            typed.push(text)
            return notReady
          }),
          sendKey: vi.fn(() => new Promise<boolean>((done) => { pressed = () => done(true) })),
          capture: async () => readyPane(), onError, onFirstTaskTaken,
        })

        controller.submit('s1', 'Early')
        await vi.advanceTimersByTimeAsync(2_500)
        controller.expectFirstTask('s1')
        for (let i = 0; i < 8; i++) controller.submit('s1', `Later ${i}`)
        controller.submitFirstTask('s1', 'Say hello')
        controller.cancel('s1')
        // The message waiting for its pane gives way, and the task's turn to be typed comes while the key is pressed.
        await vi.advanceTimersByTimeAsync(1_000)
        pressed!()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(onFirstTaskTaken).toHaveBeenCalledTimes(1)
        expect(typed.filter((text) => text === 'Say hello')).toEqual([])
        expect(onError).not.toHaveBeenCalled()
        controller.forget('s1')
      })

      it('lets the pane\'s own command be typed meanwhile, tries nothing while it is, and is typed after it', async () => {
        vi.useFakeTimers()
        const { controller, inject, typed, onError, canSend, finishCommand } = waitingPane()
        const command = '/session agent:main:plain'

        controller.submit('s1', 'Say hello', 'delivery-1')
        controller.submit('s1', 'And then this', 'delivery-2')
        await vi.advanceTimersByTimeAsync(2_000)
        const typing = controller.typeCommand('s1', command)
        const tries = inject.mock.calls.length
        await vi.advanceTimersByTimeAsync(5_000)
        expect(inject).toHaveBeenCalledTimes(tries)
        finishCommand()
        expect(await typing).toBe('typed')
        canSend()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(typed).toEqual([command, 'Say hello'])
        controller.onTurnStarted('s1', 'Say hello')
        controller.onTurnEnded('s1')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(typed).toEqual([command, 'Say hello', 'And then this'])
        expect(onError).not.toHaveBeenCalled()
        controller.forget('s1')
      })
    })

    // Found end to end (e2e/openclawShow.e2e.ts row 21): a message typed while OpenClaw's history load failed was refused
    // back into its box, where nothing sent it, as the binding pass types `/session` only into an empty box; it was given
    // up after 3 minutes and stayed there, every later message waiting behind it.
    describe('a message OpenClaw refused into its box while its history did not load', () => {
      const notReady: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: 'openclaw_not_ready' }
      const whole = { above: 0, below: 0 }
      /** A message of several lines, written as its lines. */
      const lines = (...each: string[]) => each.join('\n')
      const command = '/session agent:main:plain'
      /**
       * OpenClaw as these messages meet it. A message typed (core/input.ts types one only into a pane that reads ready with
       * an empty box) is sent while its history is loaded, and while it is not, put back into the box whole, the pane then
       * reading `no-history`. `/session` makes it ready, its history loaded unless [loads] is false. Ctrl+U deletes to its
       * line's start, and at the start joins the line above (pi-tui's editor). The box draws each line wrapped at 100
       * columns. [moveGate] holds the agent's messages while it changes host.
       */
      const openclaw = ({ loads = true, untypes = true, moveGate }: { loads?: boolean; untypes?: boolean; moveGate?: MoveGate } = {}) => {
        let box: string[] = []
        let refused = false
        let loaded = false
        let scrolled = false
        const typed: string[] = []
        const sent: string[] = []
        const keys: string[] = []
        const draw = () => box.map((line) => line.match(/.{1,100}/g)?.join('\n') ?? '').join('\n')
        const pane = () => {
          const drawn = refused ? openclawScreen('screen-history-refused.txt', draw()) : readyPane(draw())
          return scrolled ? drawn.replace(/^─+$/m, `${'─'.repeat(55)} ↑ 1 more ${'─'.repeat(55)}`) : drawn
        }
        const inject = vi.fn(async (_id: string, text: string): Promise<boolean | TerminalActionResult> => {
          const reading = readOpenclawScreen(pane())
          if (reading.state !== 'ready' || reading.box !== '') return notReady
          typed.push(text)
          if (loaded) sent.push(text)
          else {
            box = text.split('\n')
            refused = true
          }
          return true
        })
        const injectCommand = vi.fn(async () => {
          refused = false
          loaded = loads
          return true
        })
        const fake = {
          typed,
          sent,
          keys,
          /** What the person types into the box before Harness's [count]th key lands. */
          beforeKey: (_count: number) => {},
          /** The box as the person or OpenClaw left it. */
          show: (...shown: string[]) => { box = shown },
          /** OpenClaw refused what its box shows: its history did not load. */
          refuse: () => { refused = true },
          type: (line: string) => { box.push(line) },
          scroll: () => { scrolled = true },
          box: () => readOpenclawScreen(pane()).box,
        }
        const sendKey = vi.fn(async (_id: string, key: string) => {
          keys.push(key)
          fake.beforeKey(keys.length)
          if (key === 'C-u' && box.at(-1)) box[box.length - 1] = ''
          else if (key === 'C-u' && box.length > 1) box.pop()
          return true
        })
        const capture = vi.fn(async (_id: string): Promise<string | null> => pane())
        const untypeFirstTask = vi.fn(async (_id: string, _text: string) => true)
        const retypeFirstTask = vi.fn(async (_id: string, _text: string) => true)
        const onFirstTaskTaken = vi.fn()
        const onError = vi.fn()
        const onDelivery = vi.fn()
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: () => session('openclaw'),
          validateRuntime: async () => true,
          inject, injectCommand, sendKey, capture, onError, onDelivery, onFirstTaskTaken,
          ...(untypes ? { untypeFirstTask, retypeFirstTask } : {}),
          ...(moveGate ? { moveGate } : {}),
        })
        return Object.assign(fake, { controller, inject, sendKey, capture, untypeFirstTask, retypeFirstTask, onFirstTaskTaken, onError, onDelivery,
          session: () => controller.typeCommand('s1', command) })
      }

      it.each([
        ['a person\'s message', undefined],
        ['a delivery', 'delivery-1'],
      ])('%s is cleared from a box that shows exactly it, and sent once from the empty box when the pane can send', async (_, deliveryId) => {
        vi.useFakeTimers()
        const fake = openclaw()
        const receipt = vi.fn()
        // No answer goes in between the clear's keys (#6176).
        const answered: boolean[] = []
        fake.beforeKey = () => { answered.push(fake.controller.acquireControl('s1', { forAnswer: true }) !== null) }

        fake.controller.submit('s1', 'Say hello', deliveryId, receipt)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u'])
        expect(answered).toEqual([false])
        expect(fake.box()).toBe('')
        expect(fake.controller.awaitingConfirmation('s1')).toBe(false)
        expect(fake.controller.waitsForPane('s1')).toBe(true)
        expect(await fake.session()).toBe('typed')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.sent).toEqual(['Say hello'])
        fake.controller.onTurnStarted('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(fake.sent).toEqual(['Say hello'])
        expect(fake.keys).toEqual(['C-u'])
        expect(fake.onError).not.toHaveBeenCalled()
        if (deliveryId) expect(fake.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId, state: 'started' })
        else expect(receipt.mock.calls).toEqual([['started']])
        fake.controller.forget('s1')
      })

      it.each([
        ['one more character in it', (fake: ReturnType<typeof openclaw>) => fake.show('Say hello!')],
        ['the person\'s line after it', (fake: ReturnType<typeof openclaw>) => fake.type('and my own words')],
        ['it scrolled', (fake: ReturnType<typeof openclaw>) => fake.scroll()],
      ])('a box with %s is never cleared: the message keeps its bound', async (_, change) => {
        vi.useFakeTimers()
        const fake = openclaw()

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(0)
        change(fake)
        await vi.advanceTimersByTimeAsync(179_000)
        expect(fake.onError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        expect(fake.keys).toEqual([])
        expect(fake.typed).toEqual(['Say hello'])
        fake.controller.forget('s1')
      })

      it('a box that shows a paste marker is never cleared: it does not show the text', async () => {
        vi.useFakeTimers()
        const fake = openclaw()
        const message = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: check the build`).join('\n')

        fake.controller.submit('s1', message)
        await vi.advanceTimersByTimeAsync(0)
        fake.show('[paste #1 +12 lines]')
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(fake.keys).toEqual([])
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        fake.controller.forget('s1')
      })

      // Review Focus 2: OpenClaw's editor clears n lines, its cursor at the end, in at most 2n−1 presses (a blank line takes
      // one fewer, and a press on an empty box changes nothing); a line the box wraps is one line of the editor.
      it.each([
        ['three lines', 5, lines('Plan the release', 'List the risks', 'Name an owner for each')],
        ['blank lines among them', 5, lines('Plan the release', '', 'Name an owner for each')],
        ['one long line the box wraps', 1, Array.from({ length: 40 }, (_, i) => `step${i + 1}`).join(' ')],
      ])('a message of %s is cleared with %i presses, then sent once', async (_, presses, message) => {
        vi.useFakeTimers()
        const fake = openclaw()

        fake.controller.submit('s1', message)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(Array(presses).fill('C-u'))
        expect(fake.box()).toBe('')
        await fake.session()
        await vi.advanceTimersByTimeAsync(1_000)
        fake.controller.onTurnStarted('s1', message)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(fake.sent).toEqual([message])
        expect(fake.keys).toHaveLength(presses)
        expect(fake.onError).not.toHaveBeenCalled()
        fake.controller.forget('s1')
      })

      it('a message of more than 64 lines is never cleared', async () => {
        vi.useFakeTimers()
        const fake = openclaw()
        const message = Array.from({ length: 65 }, (_, i) => `Line ${i + 1}`).join('\n')

        fake.controller.submit('s1', message)
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(fake.keys).toEqual([])
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        fake.controller.forget('s1')
      })

      // Review Focus 1: the box is read again after the presses, and whatever is left there stops them.
      it('the box changed under the presses: nothing more is pressed and the message keeps its bound', async () => {
        vi.useFakeTimers()
        const fake = openclaw()
        const message = lines('Plan the release', 'List the risks', 'Name an owner for each')
        fake.beforeKey = (count) => { if (count === 1) fake.type('and my own words') }

        fake.controller.submit('s1', message)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(Array(5).fill('C-u'))
        expect(fake.box()).toBe('Plan the release')
        await vi.advanceTimersByTimeAsync(169_000)
        expect(fake.onError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        expect(fake.keys).toHaveLength(5)
        expect(fake.typed).toEqual([message])
        fake.controller.forget('s1')
      })

      it('a message is cleared once: refused again after its second paste, it is given up 3 minutes after its first', async () => {
        vi.useFakeTimers()
        const fake = openclaw({ loads: false })

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u'])
        await fake.session()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.typed).toEqual(['Say hello', 'Say hello'])
        expect(fake.box()).toBe('Say hello')
        await vi.advanceTimersByTimeAsync(168_000)
        expect(fake.onError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(5_000)
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        expect(fake.keys).toEqual(['C-u'])
        expect(fake.sent).toEqual([])
        fake.controller.forget('s1')
      })

      it.each([
        ['a person\'s message', undefined],
        ['a delivery', 'delivery-1'],
      ])('%s cleared waits untyped 3 minutes from its first paste, not from the clear', async (_, deliveryId) => {
        vi.useFakeTimers()
        const fake = openclaw()
        const receipt = vi.fn()

        fake.controller.submit('s1', 'Say hello', deliveryId, receipt)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u'])
        await vi.advanceTimersByTimeAsync(169_000)
        expect(fake.onError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(fake.onError).toHaveBeenCalledWith('s1', 'The agent did not accept the message. Please try again.')
        if (deliveryId) expect(fake.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId, state: 'rejected', reason: 'not_submitted' })
        else expect(receipt.mock.calls).toEqual([['not_submitted', 'The agent did not accept the message. Please try again.']])
        expect(fake.controller.waitsForPane('s1')).toBe(false)
        expect(fake.sent).toEqual([])
        fake.controller.forget('s1')
      })

      it('each message is cleared once: the next one refused is cleared too', async () => {
        vi.useFakeTimers()
        const fake = openclaw({ loads: false })

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(10_000)
        await fake.session()
        await vi.advanceTimersByTimeAsync(180_000)
        expect(fake.onError).toHaveBeenCalledTimes(1)
        expect(fake.keys).toEqual(['C-u'])
        fake.show()
        await fake.session()
        fake.controller.submit('s1', 'And then this')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u', 'C-u'])
        expect(fake.box()).toBe('')
        fake.controller.forget('s1')
      })

      // Found in review: typed again straight into the pane, a cleared message went past the move gate the queue's drain
      // goes through, so while its agent changed host it could reach the pane being replaced.
      it('a message cleared while its agent changes host is typed again only once the move ends', async () => {
        vi.useFakeTimers()
        const gate = new MoveGate()
        const fake = openclaw({ moveGate: gate })

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(0)
        gate.hold('h1')
        await vi.advanceTimersByTimeAsync(15_000)
        expect(fake.keys).toEqual(['C-u'])
        expect(fake.inject).toHaveBeenCalledTimes(1)
        void gate.release('h1')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.inject.mock.calls.length).toBeGreaterThan(1)
        expect(fake.controller.waitsForPane('s1')).toBe(true)
        fake.controller.forget('s1')
      })

      it('a message queued behind a cleared one is typed after it', async () => {
        vi.useFakeTimers()
        const fake = openclaw()

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(0)
        fake.controller.submit('s1', 'And then this')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u'])
        expect(await fake.session()).toBe('typed')
        await vi.advanceTimersByTimeAsync(1_000)
        fake.controller.onTurnStarted('s1', 'Say hello')
        fake.controller.onTurnEnded('s1')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.sent).toEqual(['Say hello', 'And then this'])
        expect(fake.onError).not.toHaveBeenCalled()
        fake.controller.forget('s1')
      })

      it('owns the box while it clears it, and not while the message waits untyped', async () => {
        vi.useFakeTimers()
        const fake = openclaw()
        const owned: boolean[] = []
        fake.beforeKey = () => { owned.push(fake.controller.ownsBox('s1', 'Say hel', whole)) }

        fake.controller.submit('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(owned).toEqual([true])
        expect(fake.controller.waitsForPane('s1')).toBe(true)
        expect(fake.controller.ownsBox('s1', 'my own words', whole)).toBe(false)
        fake.controller.forget('s1')
      })

      describe('a first task', () => {
        it('goes back to its row before the first key, and waits there with no error: the binding pass types it again', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          const order: string[] = []
          fake.untypeFirstTask.mockImplementation(async () => {
            order.push('untyped')
            return true
          })
          fake.beforeKey = () => { order.push('C-u') }

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.untypeFirstTask.mock.calls).toEqual([['h1', 'Say hello']])
          expect(order).toEqual(['untyped', 'C-u'])
          expect(fake.box()).toBe('')
          expect(fake.controller.awaitingConfirmation('s1')).toBe(false)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          expect(await fake.session()).toBe('typed')
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.typed).toEqual(['Say hello'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['Say hello'])
          fake.controller.onTurnStarted('s1', 'Say hello')
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          expect(fake.keys).toEqual(['C-u'])
          fake.controller.forget('s1')
        })

        it.each([
          ['its row does not move it back', true],
          ['nothing can move it back', false],
        ])('is not cleared when %s: nothing is pressed, and its row is asked again at each window', async (_, untypes) => {
          vi.useFakeTimers()
          const fake = openclaw({ untypes })
          fake.untypeFirstTask.mockResolvedValue(false)

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(30_000)
          expect(fake.untypeFirstTask).toHaveBeenCalledTimes(untypes ? 3 : 0)
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.keys).toEqual([])
          expect(fake.retypeFirstTask).not.toHaveBeenCalled()
          expect(fake.controller.awaitingConfirmation('s1')).toBe(true)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in review: an untype that threw (one made inside a binding pass's registry transaction does) counted as the
        // task's one clear, so it was never tried again, and the task failed at its bound in the box.
        it('is cleared at the next window when its row could not take it back at the first', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.untypeFirstTask.mockRejectedValueOnce(new Error('Cannot acknowledge a close intent inside an uncommitted registry transaction'))
          const warn = vi.spyOn(console, 'warn')

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          const said = warn.mock.calls.flat().filter((line) => String(line).includes('first task not taken back · Error'))
          warn.mockRestore()
          expect(fake.keys).toEqual([])
          expect(said).toHaveLength(1)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.untypeFirstTask).toHaveBeenCalledTimes(2)
          expect(fake.keys).toEqual(['C-u'])
          expect(fake.box()).toBe('')
          expect(fake.controller.awaitingConfirmation('s1')).toBe(false)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.forget('s1')
        })

        // Found in review: nothing read the box between the saved untype and the first Ctrl+U, so text the person typed
        // meanwhile was deleted with the task.
        it('is not cleared from a box the person typed into while its row was written: typed again there, it is awaited', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.untypeFirstTask.mockImplementation(async () => {
            fake.type('and my own words')
            return true
          })
          const pressed: string[] = []
          fake.beforeKey = () => { pressed.push(fake.box() ?? '') }

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(pressed).toEqual([])
          expect(fake.box()).toContain('and my own words')
          expect(fake.retypeFirstTask.mock.calls).toEqual([['h1', 'Say hello']])
          expect(fake.controller.awaitingConfirmation('s1')).toBe(true)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.forget('s1')
        })

        // Found in review: a clear cut short left its row saying the task waits untyped while the box still showed it: the
        // agent was held for text Harness did not type, and a hand-over once the box emptied would type it a second time.
        it.each([
          ['its first Ctrl+U is refused', (fake: ReturnType<typeof openclaw>) => { fake.sendKey.mockResolvedValueOnce(false) }],
          // Its pane went as the key was written: a key that throws is one refused.
          ['its first Ctrl+U throws', (fake: ReturnType<typeof openclaw>) => { fake.sendKey.mockRejectedValueOnce(new Error('pane gone')) }],
          ['its box cannot be read after the keys', (fake: ReturnType<typeof openclaw>) => {
            fake.beforeKey = () => { fake.capture.mockResolvedValueOnce(null) }
          }],
          ['its box\'s read throws after the keys', (fake: ReturnType<typeof openclaw>) => {
            fake.beforeKey = () => { fake.capture.mockRejectedValueOnce(new Error('pane gone')) }
          }],
          ['a turn ends while its row is written', (fake: ReturnType<typeof openclaw>) => {
            fake.untypeFirstTask.mockImplementationOnce(async () => {
              fake.controller.onTurnEnded('s1')
              return true
            })
          }],
        ])('a clear that does not finish, %s, types it again on its row, and it is awaited and never pasted again', async (_, cut) => {
          vi.useFakeTimers()
          const fake = openclaw()
          cut(fake)

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.retypeFirstTask.mock.calls).toEqual([['h1', 'Say hello']])
          expect(fake.retypeFirstTask.mock.invocationCallOrder[0]).toBeGreaterThan(fake.untypeFirstTask.mock.invocationCallOrder[0])
          expect(fake.controller.awaitingConfirmation('s1')).toBe(true)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.typed).toEqual(['Say hello'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        it('taken by its turn while its row is written, it is typed again there and let go', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.untypeFirstTask.mockImplementation(async () => {
            fake.controller.onTurnStarted('s1', 'Say hello')
            return true
          })

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual([])
          expect(fake.retypeFirstTask.mock.calls).toEqual([['h1', 'Say hello']])
          expect(fake.onFirstTaskTaken.mock.calls).toEqual([['s1'], ['s1']])
          expect(fake.onFirstTaskTaken.mock.invocationCallOrder[1]).toBeGreaterThan(fake.retypeFirstTask.mock.invocationCallOrder[0])
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          fake.controller.forget('s1')
        })

        it.each([
          ['cannot be typed again', (fake: ReturnType<typeof openclaw>) => { fake.retypeFirstTask.mockResolvedValue(false) }],
          // Its row's write threw: said in the log by its kind, never its words.
          ['throws as it is typed again', (fake: ReturnType<typeof openclaw>) => { fake.retypeFirstTask.mockRejectedValue(new Error('Say hello')) }],
        ])('a clear cut short whose row %s is left to its row: no key from here', async (_, row) => {
          vi.useFakeTimers()
          const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
          const fake = openclaw()
          fake.sendKey.mockResolvedValueOnce(false)
          row(fake)

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.controller.awaitingConfirmation('s1')).toBe(false)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.keys).toEqual([])
          expect(fake.typed).toEqual(['Say hello'])
          expect(warn.mock.calls.flat().join('\n')).not.toContain('Say hello')
          fake.controller.forget('s1')
          warn.mockRestore()
        })

        it('is cleared once, across its hand-over again', async () => {
          vi.useFakeTimers()
          const fake = openclaw({ loads: false })

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual(['C-u'])
          await fake.session()
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(10 * 60_000)
          expect(fake.typed).toEqual(['Say hello', 'Say hello'])
          expect(fake.box()).toBe('Say hello')
          expect(fake.keys).toEqual(['C-u'])
          expect(fake.untypeFirstTask).toHaveBeenCalledTimes(1)
          expect(fake.onError).not.toHaveBeenCalled()
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.forget('s1')
        })

        it('a message sent while it is back on its row waits behind it, and behind those queued before', async () => {
          vi.useFakeTimers()
          const fake = openclaw()

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(0)
          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.box()).toBe('')
          fake.controller.submit('s1', 'And this last')
          await vi.advanceTimersByTimeAsync(2_000)
          expect(await fake.session()).toBe('typed')
          await vi.advanceTimersByTimeAsync(5_000)
          expect(fake.sent).toEqual([])
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          for (const message of ['Say hello', 'And then this']) {
            fake.controller.onTurnStarted('s1', message)
            fake.controller.onTurnEnded('s1')
            await vi.advanceTimersByTimeAsync(1_000)
          }
          expect(fake.sent).toEqual(['Say hello', 'And then this', 'And this last'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in review: a message sent between the hand-over (`expectFirstTask`) and the task's submit was pasted first,
        // and its turn let the row's typed task go while the task still waited behind it.
        it('a message sent between its hand-over and its submit waits behind it, and only its own turn lets its row go', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          await fake.session()

          fake.controller.expectFirstTask('s1')
          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.typed).toEqual([])
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['Say hello'])
          for (const message of ['Say hello', 'And then this']) {
            fake.controller.onTurnStarted('s1', message)
            fake.controller.onTurnEnded('s1')
            await vi.advanceTimersByTimeAsync(1_000)
          }
          expect(fake.sent).toEqual(['Say hello', 'And then this'])
          expect(fake.onFirstTaskTaken.mock.calls).toEqual([['s1']])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        it('a turn of other text while it awaits its own neither ends its wait nor lets its row go', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          await fake.session()

          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.onTurnStarted('s1', 'my own words')
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          expect(fake.onFirstTaskTaken).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in the fix review: OpenClaw's editor makes each pasted tab four spaces and drops other control characters
        // (pi-tui `handlePaste`, engines/openclaw/contract.ts), so the turn of a task with a tab was read as another's: its
        // wait never ended, and the binding pass's bound failed the launch of an agent at work on it.
        it('its turn ends its wait as OpenClaw records it, a tab as four spaces', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          await fake.session()

          fake.controller.submitFirstTask('s1', 'Say\thello\u0007')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.onTurnStarted('s1', 'Say    hello')
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          expect(fake.onFirstTaskTaken.mock.calls).toEqual([['s1']])
          fake.controller.forget('s1')
        })

        // Found in review: handed over while a caller held the pane, a first task cleared once before was queued behind
        // itself, and typed never.
        it.each([
          ['the first time', async (fake: ReturnType<typeof openclaw>) => { await fake.session() }],
          ['again after its clear', async (fake: ReturnType<typeof openclaw>) => {
            fake.controller.expectFirstTask('s1')
            fake.controller.submitFirstTask('s1', 'Say hello')
            await vi.advanceTimersByTimeAsync(10_000)
            expect(fake.keys).toEqual(['C-u'])
            await fake.session()
          }],
        ])('handed over %s while a caller holds the pane, it is typed once the caller lets go', async (_, before) => {
          vi.useFakeTimers()
          const fake = openclaw()
          await before(fake)

          const release = fake.controller.acquireControl('s1')!
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(5_000)
          expect(fake.sent).toEqual([])
          release()
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['Say hello'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in review: a launch task the backend began with `/loop` was typed as OpenClaw takes it, and compared with
        // its row's text, which never matched: its row was never asked to take it back, and an adopted one got no Enter.
        it('one its engine has no /loop for is typed as the engine takes it, and its row is asked for it as it was given', async () => {
          vi.useFakeTimers()
          const fake = openclaw()

          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', '/loop Say hello')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.typed).toEqual(['Say hello'])
          expect(fake.untypeFirstTask.mock.calls).toEqual([['h1', '/loop Say hello']])
          expect(fake.keys).toEqual(['C-u'])
          fake.controller.forget('s1')

          const adopted = openclaw()
          adopted.show('Say hello')
          expect(adopted.controller.adoptTypedFirstTask('s1', '/loop Say hello')).toBe(true)
          expect(adopted.controller.ownsBox('s1', 'Say hello', whole)).toBe(true)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(adopted.keys).toEqual(['Enter'])
          adopted.controller.onTurnStarted('s1', 'Say hello')
          expect(adopted.onFirstTaskTaken.mock.calls).toEqual([['s1']])
          adopted.controller.forget('s1')
        })

        // Found in review: stopped while back on its row, a first task was typed by the hand-over after the Stop.
        it.each([
          ['while back on its row', ['Say hello'], async (fake: ReturnType<typeof openclaw>) => {
            fake.controller.expectFirstTask('s1')
            fake.controller.submitFirstTask('s1', 'Say hello')
            await vi.advanceTimersByTimeAsync(10_000)
            expect(fake.box()).toBe('')
            expect(await fake.controller.cancelConfirmed('s1')).toBe(true)
            expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
            await fake.session()
            fake.controller.expectFirstTask('s1')
            expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
            fake.controller.submitFirstTask('s1', 'Say hello')
          }],
          ['while it waits for a caller to let go of the pane', [], async (fake: ReturnType<typeof openclaw>) => {
            await fake.session()
            const release = fake.controller.acquireControl('s1')!
            fake.controller.expectFirstTask('s1')
            fake.controller.submitFirstTask('s1', 'Say hello')
            expect(await fake.controller.cancelConfirmed('s1')).toBe(true)
            release()
          }],
        ])('stopped %s, it is typed no more, and its row lets it go', async (_, typed, stop) => {
          vi.useFakeTimers()
          const fake = openclaw()

          await stop(fake)
          await vi.advanceTimersByTimeAsync(60_000)
          expect(fake.typed).toEqual(typed)
          expect(fake.sent).toEqual([])
          expect(fake.onFirstTaskTaken.mock.calls).toEqual([['s1']])
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          fake.controller.forget('s1')
        })
      })

      // Decision 7: a daemon that stopped between typing the first task and its confirmation left it on the row as typed
      // (lib/registry.ts `firstTaskTyped`); the daemon after it awaits it again (core/agents/bind.ts), and never pastes it.
      describe('a first task an earlier daemon typed', () => {
        it('gets one Enter from a ready box that holds exactly it, and is never pasted', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.show('Say hello')

          expect(fake.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          expect(fake.controller.awaitingConfirmation('s1')).toBe(true)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual(['Enter'])
          fake.show()
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.keys).toEqual(['Enter'])
          expect(fake.typed).toEqual([])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.onTurnStarted('s1', 'Say hello')
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          fake.controller.forget('s1')
        })

        it('in a box whose history did not load, goes back to its row before the first key, then is cleared', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          const order: string[] = []
          fake.untypeFirstTask.mockImplementation(async () => {
            order.push('untyped')
            return true
          })
          fake.beforeKey = () => { order.push('C-u') }
          fake.show('Say hello')
          fake.refuse()

          expect(fake.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.untypeFirstTask.mock.calls).toEqual([['h1', 'Say hello']])
          expect(order).toEqual(['untyped', 'C-u'])
          expect(fake.box()).toBe('')
          expect(fake.controller.awaitingConfirmation('s1')).toBe(false)
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.typed).toEqual([])
          expect(fake.keys).toEqual(['C-u'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in review: on a pane it could not read it got the blind Enters a message typed here gets, though this daemon
        // never pasted it and the box may hold the person's draft.
        it.each([
          ['in an empty box on a ready pane, which sent it', (_fake: ReturnType<typeof openclaw>) => {}],
          ['on a pane it cannot read', (fake: ReturnType<typeof openclaw>) => { fake.capture.mockResolvedValue(null) }],
        ])('%s, gets no key', async (_, pane) => {
          vi.useFakeTimers()
          const fake = openclaw()
          pane(fake)

          expect(fake.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(fake.keys).toEqual([])
          expect(fake.typed).toEqual([])
          expect(fake.onError).not.toHaveBeenCalled()
          expect(fake.controller.firstTaskWaiting('s1')).toBe(true)
          fake.controller.forget('s1')
        })

        it.each([
          ['a second time', ({ controller }: ReturnType<typeof paneController>) => { controller.adoptTypedFirstTask('s1', 'Say hello') }],
          ['while a first task of this daemon\'s is expected', ({ controller }: ReturnType<typeof paneController>) => controller.expectFirstTask('s1')],
          ['while a message awaits its turn', async ({ controller }: ReturnType<typeof paneController>) => {
            controller.submit('s1', 'And then this')
            await vi.waitFor(() => expect(controller.awaitingConfirmation('s1')).toBe(true))
          }],
          ['while a message is being typed', ({ controller, inject }: ReturnType<typeof paneController>) => {
            inject.mockImplementationOnce(() => new Promise<boolean>(() => {}))
            controller.submit('s1', 'And then this')
          }],
          ['while a turn is open', ({ controller }: ReturnType<typeof paneController>) => controller.onTurnStarted('s1', 'And then this')],
        ])('is not taken %s', async (_, before) => {
          const given = paneController(() => readyPane('Say hello'))

          await before(given)
          expect(given.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(false)
          given.controller.forget('s1')
        })

        it('is not taken for an agent that is gone', () => {
          const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
            getSession: () => undefined, validateRuntime: async () => true, inject: async () => true, sendKey: async () => true, onError: () => {} })

          expect(controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(false)
          expect(controller.firstTaskWaiting('s1')).toBe(false)
        })

        // Review Focus 3: a message sent while it is unconfirmed waits behind it and is never pasted ahead of it.
        it('a message sent while it awaits its turn waits behind it, and is typed once that turn has ended', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.show('Say hello')

          fake.controller.adoptTypedFirstTask('s1', 'Say hello')
          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual(['Enter'])
          fake.show()
          await vi.advanceTimersByTimeAsync(60_000)
          expect(fake.typed).toEqual([])
          fake.controller.onTurnStarted('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.typed).toEqual([])
          fake.controller.onTurnEnded('s1')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.typed).toEqual(['And then this'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        it('a message already waiting for its pane is not typed while it awaits its turn, even into an empty box', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.show('Say hello')

          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(2_000)
          expect(fake.controller.waitsForPane('s1')).toBe(true)
          expect(fake.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual(['Enter'])
          fake.show()
          await vi.advanceTimersByTimeAsync(60_000)
          expect(fake.typed).toEqual([])
          fake.controller.onTurnStarted('s1', 'Say hello')
          fake.controller.onTurnEnded('s1')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.typed).toEqual(['And then this'])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        // Found in review: a message waiting for its pane went ahead of the task once it was cleared back to its row, and its
        // turn let go of the task's row while the task waited behind it.
        it('a message already waiting for its pane gives way to it once it is cleared back to its row', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          fake.show('Say hello')
          fake.refuse()

          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(2_000)
          expect(fake.controller.waitsForPane('s1')).toBe(true)
          expect(fake.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
          await vi.advanceTimersByTimeAsync(10_000)
          expect(fake.keys).toEqual(['C-u'])
          expect(await fake.session()).toBe('typed')
          await vi.advanceTimersByTimeAsync(5_000)
          expect(fake.sent).toEqual([])
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['Say hello'])
          fake.controller.onTurnStarted('s1', 'Say hello')
          fake.controller.onTurnEnded('s1')
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['Say hello', 'And then this'])
          expect(fake.onFirstTaskTaken.mock.calls).toEqual([['s1']])
          expect(fake.onError).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })

        it('confirmed by its user row, waits no more, with no key and no error, and a message behind it goes on', async () => {
          vi.useFakeTimers()
          const fake = openclaw()
          await fake.session()
          fake.show('Say hello')

          fake.controller.adoptTypedFirstTask('s1', 'Say hello')
          fake.controller.submit('s1', 'And then this')
          await vi.advanceTimersByTimeAsync(5_000)
          fake.show()
          fake.controller.firstTaskConfirmed('s1')
          expect(fake.controller.firstTaskWaiting('s1')).toBe(false)
          await vi.advanceTimersByTimeAsync(1_000)
          expect(fake.sent).toEqual(['And then this'])
          fake.controller.firstTaskConfirmed('s1')
          expect(fake.controller.awaitingConfirmation('s1')).toBe(true)
          expect(fake.keys).toEqual([])
          expect(fake.onError).not.toHaveBeenCalled()
          expect(fake.onFirstTaskTaken).not.toHaveBeenCalled()
          fake.controller.forget('s1')
        })
      })

      // The row keeps a typed first task until a turn takes it (lib/registry.ts `firstTaskTyped`): only that turn lets it go.
      it.each([
        ['an earlier daemon typed', (controller: SessionInputController) => { controller.adoptTypedFirstTask('s1', 'Say hello') }],
        ['typed here', (controller: SessionInputController) => {
          controller.expectFirstTask('s1')
          controller.submitFirstTask('s1', 'Say hello')
        }],
      ])('a turn that takes a first task %s lets its row go once; a stop or a forget does not', async (_, give) => {
        vi.useFakeTimers()
        const taken = openclaw()
        give(taken.controller)
        await vi.advanceTimersByTimeAsync(0)
        taken.controller.onTurnStarted('s1', 'Say hello')
        taken.controller.onTurnEnded('s1')
        taken.controller.onTurnStarted('s1', 'And then this')
        expect(taken.onFirstTaskTaken.mock.calls).toEqual([['s1']])
        taken.controller.forget('s1')

        const stopped = openclaw()
        give(stopped.controller)
        await vi.advanceTimersByTimeAsync(0)
        expect(await stopped.controller.cancelConfirmed('s1')).toBe(true)
        stopped.controller.onTurnStarted('s1', 'Say hello')
        const forgotten = openclaw()
        give(forgotten.controller)
        await vi.advanceTimersByTimeAsync(0)
        forgotten.controller.forget('s1')
        forgotten.controller.onTurnStarted('s1', 'Say hello')
        expect(stopped.onFirstTaskTaken).not.toHaveBeenCalled()
        expect(forgotten.onFirstTaskTaken).not.toHaveBeenCalled()
        stopped.controller.forget('s1')
        forgotten.controller.forget('s1')
      })

      // Found building the adoption (decision 7): a message queued behind a first task cleared back to its row refused the
      // `/session` its pane needed, so the task failed at its bound; and let past it, the message would go first.
      it.each([
        ['typed here', (fake: ReturnType<typeof openclaw>) => {
          fake.controller.expectFirstTask('s1')
          fake.controller.submitFirstTask('s1', 'Say hello')
        }],
        ['an earlier daemon typed', (fake: ReturnType<typeof openclaw>) => {
          fake.show('Say hello')
          fake.refuse()
          fake.controller.adoptTypedFirstTask('s1', 'Say hello')
        }],
      ])('a message queued behind a first task %s and cleared to its row lets its /session be typed, and goes once a turn took the task', async (_, give) => {
        vi.useFakeTimers()
        const fake = openclaw()

        give(fake)
        await vi.advanceTimersByTimeAsync(0)
        fake.controller.submit('s1', 'And then this')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fake.keys).toEqual(['C-u'])
        expect(fake.box()).toBe('')
        expect(await fake.session()).toBe('typed')
        await vi.advanceTimersByTimeAsync(5_000)
        expect(fake.sent).toEqual([])
        fake.controller.expectFirstTask('s1')
        fake.controller.submitFirstTask('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.sent).toEqual(['Say hello'])
        fake.controller.onTurnStarted('s1', 'Say hello')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.sent).toEqual(['Say hello'])
        fake.controller.onTurnEnded('s1')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fake.sent).toEqual(['Say hello', 'And then this'])
        expect(fake.onError).not.toHaveBeenCalled()
        fake.controller.forget('s1')
      })
    })

    // Found in review: on a pane that can send, Harness's own refused message, scrolled in its box, read as the person's
    // text, and the agent was held for it until Harness's own Enter sent it.
    it('owns, on a pane that can send, a box its Enter would send, and on one whose history did not load only the whole message', async () => {
      const { controller } = paneController(() => scrolled)
      const shown = readOpenclawScreen(scrolled)

      controller.submit('s1', longMessage)
      await vi.waitFor(() => expect(controller.awaitingConfirmation('s1')).toBe(true))
      expect(shown.state).toBe('ready')
      expect(controller.ownsBox('s1', shown.box, shown.boxHidden, 'ready')).toBe(true)
      expect(controller.ownsBox('s1', 'my own words', shown.boxHidden, 'ready')).toBe(false)
      expect(controller.ownsBox('s1', shown.box, shown.boxHidden, 'no-history')).toBe(false)
      expect(controller.ownsBox('s1', shown.box, shown.boxHidden)).toBe(false)
      controller.forget('s1')
    })

    it('owns the box while it types into it, and while it shows exactly, whole, the message awaiting confirmation', async () => {
      let paste!: (done: boolean) => void
      let command!: (done: boolean) => void
      const { controller, inject, injectCommand } = paneController(() => readyPane())
      const whole = { above: 0, below: 0 }
      inject.mockImplementationOnce(() => new Promise<boolean>((done) => { paste = done }))

      expect(controller.ownsBox('s1', 'Say hello', whole)).toBe(false)
      controller.submit('s1', 'Say hello')
      await vi.waitFor(() => expect(inject).toHaveBeenCalled())
      expect(controller.ownsBox('s1', 'Say hel', whole)).toBe(true)
      paste(true)
      await vi.waitFor(() => expect(controller.ownsBox('s1', 'my own words', whole)).toBe(false))
      expect(controller.ownsBox('s1', 'Say hello', whole)).toBe(true)
      expect(controller.ownsBox('s1', 'Say  hello', whole)).toBe(true)
      expect(controller.ownsBox('s1', 'Say hello!', whole)).toBe(false)
      expect(controller.ownsBox('s1', 'Say hello', { above: 1, below: 0 })).toBe(false)
      expect(controller.ownsBox('s1', '', whole)).toBe(false)
      controller.onTurnStarted('s1', 'Say hello')
      controller.onTurnEnded('s1')
      expect(controller.ownsBox('s1', 'Say hello', whole)).toBe(false)
      injectCommand.mockImplementationOnce(() => new Promise<boolean>((done) => { command = done }))
      const typing = controller.typeCommand('s1', '/session agent:main:plain')
      expect(controller.ownsBox('s1', '/session agent:main', whole)).toBe(true)
      command(true)
      expect(await typing).toBe('typed')
      expect(controller.ownsBox('s1', '/session agent:main', whole)).toBe(false)
      controller.forget('s1')
    })
  })

  describe('Claude Code and Codex readings from their engine worker', () => {
    const held = <T,>() => {
      let resolve!: (value: T) => void
      return { promise: new Promise<T>(settle => { resolve = settle }), resolve }
    }

    it.each(['claude', 'codex'] as const)('%s: no reading of the composer is no evidence: no Enter, and the message unconfirmed', async engine => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn(), onDelivery = vi.fn()
      const read = vi.fn(async () => null)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, read },
        getSession: () => session(engine), validateRuntime: async () => true, inject: async () => true, sendKey, onDelivery,
        capture: async () => engine === 'claude' ? claudeBox('hello') : codexComposer('hello'), onError })
      controller.submit('s1', 'hello', 'delivery-1')
      await vi.advanceTimersByTimeAsync(30_000)
      // The draft is on screen: the core's own reading would have pressed Enter. It is not the core's to read.
      expect(read).toHaveBeenCalledWith(session(engine), engine === 'claude' ? claudeBox('hello') : codexComposer('hello'), 'hello')
      expect(sendKey).not.toHaveBeenCalled()
      expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'dispatch_ambiguous' })
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
      controller.forget('s1')
    })

    it('a reader that throws is no reading either', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen,
        submission: { ...inlineSubmission, read: async () => { throw new Error('worker gone') } },
        getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey,
        capture: async () => claudeBox('hello'), onError })
      controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
      controller.forget('s1')
    })

    it('a reading that comes back after the turn started decides nothing', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true), onError = vi.fn()
      const reading = held<{ draft: boolean; composer: boolean; nativeDraft: 'pending'; box: 'own' } | null>()
      const read = vi.fn(() => reading.promise)
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, read },
        getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey,
        capture: async () => claudeBox('hello'), onError })
      controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(3_100)
      expect(read).toHaveBeenCalledOnce()
      controller.onTurnStarted('s1', 'hello')
      reading.resolve({ draft: true, composer: true, nativeDraft: 'pending', box: 'own' })
      await vi.advanceTimersByTimeAsync(30_000)
      expect(sendKey).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      controller.forget('s1')
    })

    describe('a message sent while its engine starts, its turn starting after the verify window', () => {
      // The engine draws its composer before its first hook binds the conversation: the message is typed under
      // the launch's record, which is rebuilt, bound, before the check after the paste. The readings here are
      // the fenced ones core composes (core/engines/screens.ts, submissions.ts): each refuses a record that is
      // no longer the agent's binding.
      const engineProcess = (pid: number): ProcessIdentity => ({ pid, executable: 'engine', startMarker: `start ${pid}` })
      const starting = (engine: 'claude' | 'codex'): RegisteredSession => ({ ...session(engine), launch: { state: 'ready' }, sessionId: '',
        boundAt: null, transcriptPath: null })
      const bound = (engine: 'claude' | 'codex'): RegisteredSession => ({ ...session(engine), boundAt: 5, processIdentity: engineProcess(7) })
      const run = async (engine: 'claude' | 'codex', typed: RegisteredSession, after: RegisteredSession) => {
        let current = typed
        const sendKey = vi.fn(async () => true), onError = vi.fn()
        const resolve = () => current
        const screens = createScreens({ handles: () => false, transport: { read: vi.fn() }, resolve,
          inline: (name, capture) => capture === null ? undefined : screenFor(name).inspect(capture) })
        const submission = createSubmissions({ policy: submissionPolicy, stop: stopPolicy, seesTurns: () => false, handles: () => false, transport: { read: vi.fn(), echo: vi.fn() },
          resolve, inline: name => submissionFor(name) })
        const controller = new SessionInputController({ readScreen: screens.read, submission, getSession: () => current,
          validateRuntime: async () => true, inject: async () => { current = after; return true }, sendKey,
          // Taken off the composer, its turn not started yet.
          capture: async () => engine === 'claude' ? claudeBox('') : codexComposer(''), onError })
        vi.useFakeTimers()
        controller.submit('s1', 'sent while it was starting')
        await vi.advanceTimersByTimeAsync(5_000)
        controller.onTurnStarted('s1', 'sent while it was starting')
        await vi.advanceTimersByTimeAsync(30_000)
        controller.forget('s1')
        return { sendKey, onError }
      }

      it.each(['claude', 'codex'] as const)('%s: read under its first bind, the message is taken: no failure, no second Enter', async engine => {
        const { sendKey, onError } = await run(engine, starting(engine), bound(engine))
        expect(onError).not.toHaveBeenCalled()
        expect(sendKey).not.toHaveBeenCalled()
      })

      it.each([
        ['a rotation of a bound conversation', bound('claude'), { ...bound('claude'), sessionId: 's2', boundAt: 9 }],
        ['another process than the one it knew', { ...starting('claude'), processIdentity: engineProcess(6) }, bound('claude')],
        ['another pane', starting('claude'), { ...bound('claude'), tmuxPane: '%2' }],
      ])('%s still fails closed: unconfirmed, and no second Enter', async (_name, typed, after) => {
        const { sendKey, onError } = await run('claude', typed, after)
        expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
        expect(sendKey).not.toHaveBeenCalled()
      })
    })

    it('a pending draft, as the worker reads it, is what lets the core press Enter again', async () => {
      vi.useFakeTimers()
      const sendKey = vi.fn(async () => true)
      // The pane holds no draft as the core would read it; the engine says its composer still holds the prompt.
      const read = vi.fn(async () => ({ draft: true, composer: true, nativeDraft: 'pending' as const, box: 'own' as const }))
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, read },
        getSession: () => session('codex'), validateRuntime: async () => true, inject: async () => true, sendKey,
        capture: async () => codexComposer(''), onError: vi.fn() })
      controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(1_600)
      expect(sendKey).toHaveBeenCalledWith('h1', 'Enter', expect.any(Function))
      controller.forget('s1')
    })

    it('a turn\'s prompt the engine wrapped settles its receipt once read, and the pane at once', async () => {
      const echo = held<{ start: number; end: number } | null>()
      const onDelivery = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, echo: () => echo.promise },
        getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
        onError: vi.fn(), onDelivery })
      controller.submit('s1', 'peer question', 'delivery-1')
      await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'delivered' })))
      const recorded = '<pasted_content id="04e3">\npeer question\n</pasted_content id="04e3">'
      controller.onTurnStarted('s1', recorded)
      // Nothing waits on the reading: the delivery is no longer the pane's to cancel, or to lose with the agent.
      expect(controller.cancelDelivery('delivery-1')).toBe(false)
      controller.forget('s1')
      expect(onDelivery).not.toHaveBeenCalledWith(expect.objectContaining({ reason: 'agent_gone' }))
      echo.resolve({ start: recorded.indexOf('peer'), end: recorded.indexOf('\n</') })
      await vi.waitFor(() => expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'started' }))
    })

    const noEcho: Array<[string, () => Promise<null>]> = [
      ['no reading', async () => null],
      ['a failed reading', async () => { throw new Error('worker gone') }],
    ]
    it.each(noEcho)('%s of a wrapped prompt is no match', async (_name, echo) => {
      const onDelivery = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, echo },
        getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
        onError: vi.fn(), onDelivery })
      controller.submit('s1', 'peer question', 'delivery-1')
      await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ state: 'delivered' })))
      controller.onTurnStarted('s1', '<pasted_content id="04e3">\npeer question\n</pasted_content id="04e3">')
      await vi.waitFor(() => expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'prompt_mismatch' }))
      controller.forget('s1')
    })

    it('an exact echo needs no reading, and a different prompt typed by hand is still noticed', async () => {
      const echo = vi.fn(inlineSubmission.echo)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const onSubmitted = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, echo },
        getSession: () => session('claude'), validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
        onError: vi.fn(), onSubmitted })
      const turn = async (typed: string, recorded: string) => {
        controller.submit('s1', typed)
        await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('s1', typed))
        controller.onTurnStarted('s1', recorded)
        await new Promise(resolve => setTimeout(resolve, 0))
        controller.onTurnEnded('s1')
      }
      await turn('hello', 'hello')
      expect(echo).not.toHaveBeenCalled()
      await turn('second', '<pasted_content id="aa">\nsecond\n</pasted_content id="aa">')
      expect(echo).toHaveBeenCalledOnce()
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('observed a different terminal prompt'))
      await turn('third', 'typed by hand')
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('observed a different terminal prompt')))
      expect(echo).toHaveBeenCalledTimes(2)
      // Another engine's record is compared whole, at once, as before.
      const other = new SessionInputController({ readScreen: readInlineScreen, submission: { ...inlineSubmission, echo },
        getSession: () => session('commandcode'), validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
        onError: vi.fn(), onSubmitted })
      other.submit('s1', 'fourth')
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('s1', 'fourth'))
      warn.mockClear()
      other.onTurnStarted('s1', 'not fourth')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('observed a different terminal prompt'))
      expect(echo).toHaveBeenCalledTimes(2)
      warn.mockRestore()
      controller.forget('s1')
      other.forget('s1')
    })
    // The reader asked about a turn seen start as the person's message was written: what came in that wait ends it as it
    // would have before it, and the check of its Enter is never armed on words a Stop put back.
    describe('the engine\'s reader asked after the write', () => {
      const words = 'half a made-up sentence', wrapped = `<pasted_content id="04e3">\n${words}\n</pasted_content id="04e3">`
      const screen = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', 'claude', '__fixtures__',
        `${name}-2.1.358-80x24.txt`), 'utf8')
      const asked = () => {
        vi.useFakeTimers()
        const echo = held<{ start: number; end: number } | null>()
        const sendKey = vi.fn(async (_id: string, _key: string) => true), receipt = vi.fn(), onSubmitted = vi.fn()
        // At work, the words in its box, until a Stop's key is in; then idle with them there (Claude Code 2.1.358).
        const capture = async () => screen(sendKey.mock.calls.length ? 'stop-draft-ended' : 'stop-draft')
        const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen,
          submission: { ...inlineSubmission, echo: () => echo.promise }, getSession: () => session('claude'), validateRuntime: async () => true,
          inject: async () => { controller.onTurnStarted('s1', wrapped); return true }, sendKey, capture, onError: vi.fn(), onSubmitted })
        controller.submit('s1', words, undefined, receipt)
        const enters = () => sendKey.mock.calls.filter(([, key]) => key === 'Enter')
        return { echo, controller, receipt, onSubmitted, enters, said: () => receipt.mock.calls.map(([outcome]) => outcome) }
      }

      it('a Stop during the reader\'s wait after the write presses no second Enter', async () => {
        const t = asked()
        await vi.advanceTimersByTimeAsync(0)
        void t.controller.cancel('s1')
        await vi.advanceTimersByTimeAsync(1_000)
        t.echo.resolve(null)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(t.enters()).toEqual([])
        expect(t.said().filter((outcome) => outcome === 'cancelled')).toHaveLength(1)
        t.controller.forget('s1')
        vi.useRealTimers()
      })

      it('the agent forgotten during the reader\'s wait after the write ends it as forgotten', async () => {
        const t = asked()
        await vi.advanceTimersByTimeAsync(0)
        t.controller.forget('s1')
        t.echo.resolve(null)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(t.enters()).toEqual([])
        expect(t.receipt.mock.calls).toEqual([['ambiguous', GONE]])
        vi.useRealTimers()
      })

      it('the daemon stopping during the reader\'s wait after the write ends it as stopping', async () => {
        const t = asked()
        await vi.advanceTimersByTimeAsync(0)
        const answered = t.controller.answerWaiting()
        await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS)
        await answered
        const told = [...t.receipt.mock.calls]
        expect(told).toHaveLength(1)
        t.echo.resolve(null)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(t.enters()).toEqual([])
        expect(t.receipt.mock.calls).toEqual(told)
        expect(t.onSubmitted).not.toHaveBeenCalled()
        vi.useRealTimers()
      })
    })
  })

  it('does not error or press Enter for Codex once the prompt has left the composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => codexComposer('\u001b[2mFind and fix a bug in @filename\u001b[0m', '  gpt-5.5 medium ·'),
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('retries Enter then errors for Codex while the prompt stays in the composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => codexComposer('hello'),
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600 * 3)

    expect(sendKey).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
    controller.forget('s1')
  })

  it('falls back to blind retry/error when no pane capture is available', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600 * 3)

    expect(sendKey).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('did not accept'))
    controller.forget('s1')
  })

  it('does not press Enter after an ambiguous submission when capture cannot prove the draft is pending', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const ambiguous: TerminalActionResult = {
      state: 'unknown', dispatch: 'possibly_executed', reason: 'response was lost',
    }
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => ambiguous,
      sendKey,
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600)

    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('allows one evidence-backed Enter after an ambiguous submission leaves the exact draft in the composer', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const ambiguous: TerminalActionResult = {
      state: 'unknown', dispatch: 'possibly_executed', reason: 'response was lost',
    }
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => ambiguous,
      sendKey,
      capture: async () => codexComposer('hello'),
      onError: vi.fn(),
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600)

    expect(sendKey).toHaveBeenCalledTimes(1)
    controller.forget('s1')
  })

  it('does not press Enter after ambiguous submission when repeated capture shows the draft absent', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const onError = vi.fn()
    const ambiguous: TerminalActionResult = {
      state: 'unknown', dispatch: 'possibly_executed', reason: 'response was lost',
    }
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => ambiguous,
      sendKey,
      capture: async () => '› \ngpt-5.6 medium ·',
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600 * 7)

    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('requires fresh draft evidence before retrying an ambiguously completed Enter', async () => {
    vi.useFakeTimers()
    // Read after the paste and again right before its Enter, then nothing.
    const captures = [codexComposer('hello'), codexComposer('hello'), null]
    const sendKey = vi.fn(async (_target: string, _key: string): Promise<TerminalActionResult> => ({
      state: 'unknown', dispatch: 'possibly_executed', reason: 'Enter response was lost',
    }))
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => captures.shift() ?? null,
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600 * 2)

    expect(sendKey).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('does not re-arm Cursor after an ambiguous submission clears the exact draft', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async (_target: string, _key: string) => true)
    const onError = vi.fn()
    const ambiguous: TerminalActionResult = {
      state: 'unknown', dispatch: 'possibly_executed', reason: 'response was lost',
    }
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'),
      validateRuntime: async () => true,
      inject: async () => ambiguous,
      sendKey,
      capture: async () => '→ \nAuto',
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600)

    expect(sendKey.mock.calls.filter(([, key]) => key === 'Enter')).toHaveLength(0)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('requires fresh Cursor draft evidence after an ambiguously completed Enter', async () => {
    vi.useFakeTimers()
    // Read after the paste and again right before its Enter, then nothing.
    const captures = ['→ hello\nAuto', '→ hello\nAuto', null]
    const sendKey = vi.fn(async (_target: string, _key: string): Promise<TerminalActionResult> => ({
      state: 'unknown', dispatch: 'possibly_executed', reason: 'key response was lost',
    }))
    const onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('cursor'),
      validateRuntime: async () => true,
      inject: async () => true,
      sendKey,
      capture: async () => captures.shift() ?? null,
      onError,
    })

    controller.submit('s1', 'hello')
    await vi.advanceTimersByTimeAsync(1_600 * 2)

    expect(sendKey.mock.calls.filter(([, key]) => key === 'Enter')).toHaveLength(1)
    expect(onError).toHaveBeenCalledWith('s1', expect.stringContaining('could not be confirmed'))
    controller.forget('s1')
  })

  it('serializes chat input behind a native runtime control lock', async () => {
    const injected: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async (_pane, content) => { injected.push(content); return true },
      sendKey: async () => true, onError: vi.fn(),
    })

    const release = controller.acquireControl('s1')
    expect(release).toBeTypeOf('function')
    expect(controller.acquireControl('s1')).toBeNull()
    expect(controller.controlHeld('s1')).toBe(true)
    controller.submit('s1', 'wait behind control')
    expect(injected).toEqual([])

    release?.()
    expect(controller.controlHeld('s1')).toBe(false)
    await vi.waitFor(() => expect(injected).toEqual(['wait behind control']))
    controller.forget('s1')
  })
})

describe('delivery correlation', () => {
  afterEach(() => vi.useRealTimers())

  function setup(overrides: Partial<ConstructorParameters<typeof SessionInputController>[0]> = {}) {
    const onDelivery = vi.fn()
    const inject = vi.fn(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true,
      inject, sendKey: async () => true, onError: vi.fn(), onDelivery, ...overrides,
    })
    return { controller, onDelivery, inject }
  }

  it('correlates a matching observed turn after successful delivery', async () => {
    const { controller, onDelivery } = setup()
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'delivered' }))
    controller.onTurnStarted('s1', 'hello')
    expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered', 'started'])
    controller.forget('s1')
  })

  it('does not claim a started receipt or press Enter when only composer clearance was observed', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const { controller, onDelivery } = setup({ sendKey, capture: async () => '› \n' })
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sendKey).not.toHaveBeenCalled()
    expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered', 'unknown'])
    controller.forget('s1')
  })

  it('buffers a turn observed before the paste promise resolves', async () => {
    let release!: (value: boolean) => void
    const { controller, onDelivery } = setup({ inject: () => new Promise<boolean>((resolve) => { release = resolve }) })
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    controller.onTurnStarted('s1', 'hello')
    release(true)
    await vi.waitFor(() => expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered', 'started']))
    controller.forget('s1')
  })

  it('does not attribute a different human prompt to the delivery', async () => {
    const { controller, onDelivery } = setup()
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledTimes(2))
    controller.onTurnStarted('s1', 'different')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'prompt_mismatch' }))
    controller.forget('s1')
  })

  it('revokes a queued delivery without touching the terminal', () => {
    const { controller, onDelivery, inject } = setup({ getSession: () => session('commandcode') })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'hello', 'delivery-1')
    expect(controller.cancelDelivery('delivery-1')).toBe(true)
    controller.onTurnEnded('s1')
    expect(inject).not.toHaveBeenCalled()
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'rejected', reason: 'cancelled' })
    controller.forget('s1')
  })

  it('revokes during runtime validation before any paste', async () => {
    let release!: (value: boolean) => void
    const { controller, inject } = setup({ validateRuntime: () => new Promise<boolean>((resolve) => { release = resolve }) })
    controller.submit('s1', 'hello', 'delivery-1')
    expect(controller.cancelDelivery('delivery-1')).toBe(true)
    release(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('reports queue saturation and expiration without pasting', () => {
    vi.useFakeTimers()
    const { controller, onDelivery, inject } = setup({ getSession: () => session('commandcode') })
    controller.setTurnOpen('s1', true)
    for (let i = 0; i < 9; i++) controller.submit('s1', 'hello', `delivery-${i}`)
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-8', state: 'rejected', reason: 'queue_full' })
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
    controller.onTurnEnded('s1')
    expect(onDelivery.mock.calls.filter(([event]) => event.reason === 'queue_expired')).toHaveLength(8)
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it.each([
    ['missing agent', { getSession: () => undefined }, 'agent_gone'],
    ['missing process', { validateRuntime: async () => false }, 'runtime_gone_pre_paste'],
    ['failed paste', { inject: async () => false }, 'paste_failed'],
  ] as const)('rejects %s before successful delivery', async (_label, overrides, reason) => {
    const { controller, onDelivery } = setup(overrides)
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.waitFor(() => expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'rejected', reason }))
    controller.forget('s1')
  })

  it('reports ambiguous paste as unknown and never repastes', async () => {
    vi.useFakeTimers()
    const inject = vi.fn(async (): Promise<TerminalActionResult> => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timeout' }))
    const { controller, onDelivery } = setup({ inject })
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.advanceTimersByTimeAsync(1_600)
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'dispatch_ambiguous' })
    expect(inject).toHaveBeenCalledTimes(1)
    controller.forget('s1')
  })

  it('reports retry exhaustion as unknown after the body was pasted', async () => {
    vi.useFakeTimers()
    const { controller, onDelivery } = setup()
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.advanceTimersByTimeAsync(4_600)
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'not_submitted' })
    controller.forget('s1')
  })

  it('reports process loss after paste as unknown', async () => {
    vi.useFakeTimers()
    const validateRuntime = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
    const { controller, onDelivery } = setup({ validateRuntime })
    controller.submit('s1', 'hello', 'delivery-1')
    await vi.advanceTimersByTimeAsync(1_600)
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-1', state: 'unknown', reason: 'runtime_gone_post_paste' })
    controller.forget('s1')
  })
})

// #4836: builders' `harness send` messages sat `[inject] queued` for many minutes while the agent worked, though Claude Code
// and Codex take typing mid-turn as a person's message does. A delivery to them goes at once; the holds that stay are a
// delivery's paste under way, a control held, a cancel pressing, and a dialog on the pane. One typed into a running turn is
// written, and its own turn is never seen (Codex steers the running turn with it): `unknown`, never `started`, which says
// the turn running is its own. Said `started`, a quiet line (an agent browser's ready or stopped) made that turn, the
// person's, end with no recap and no notification (core/deliveries.ts `quietStarted`).
describe('a delivery sent while the agent works', () => {
  afterEach(() => vi.useRealTimers())

  const held = (reason: string): TerminalActionResult => ({ state: 'failed', dispatch: 'not_started', reason })

  function setup(engine: 'claude' | 'codex' | 'commandcode' | 'opencode' | 'agy', overrides: Partial<ConstructorParameters<typeof SessionInputController>[0]> = {}) {
    const onDelivery = vi.fn(), onError = vi.fn(), sendKey = vi.fn(async () => true)
    const inject = vi.fn(async (_target: string, _text: string): Promise<boolean | TerminalActionResult> => true)
    const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(engine), validateRuntime: async () => true, sendKey,
      capture: async () => claudeBox(''), beforeTeamWrite: async () => null, onError, onDelivery, ...overrides,
      inject: sayingTaken(() => controller, overrides.inject ?? inject) })
    const events = (deliveryId: string) => onDelivery.mock.calls.map(([event]) => event)
      .filter(event => event.deliveryId === deliveryId).map(event => event.reason ? `${event.state} ${event.reason}` : event.state)
    // The mocks the controller was given: an override's own when the case passes one.
    return { controller, onDelivery, onError, events,
      sendKey: (overrides.sendKey ?? sendKey) as typeof sendKey, inject: (overrides.inject ?? inject) as typeof inject }
  }

  it.each(['claude', 'codex', 'agy'] as const)('%s: types it at once, queues nothing, and settles it as the turn\'s follow-up', async engine => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const t = setup(engine)
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'from a builder', undefined, expect.any(Object))
      expect(t.events('team:service:messages:A')).toEqual(['queued', ...engine === 'claude' ? ['queued entered'] : [], 'delivered', 'unknown typed_mid_turn'])
      expect(log.mock.calls.some(([line]) => String(line).includes(' queued · '))).toBe(false)
      // Nothing awaits it: no Enter is pressed again while the turn runs, nor once it ends, and the turn's end
      // settles nothing more.
      await vi.advanceTimersByTimeAsync(30_000)
      t.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(t.sendKey).not.toHaveBeenCalled()
      expect(t.events('team:service:messages:A')).toEqual(['queued', ...engine === 'claude' ? ['queued entered'] : [], 'delivered', 'unknown typed_mid_turn'])
      t.controller.forget('s1')
    } finally { log.mockRestore() }
  })

  it('agy: one read inside the running turn, the turn its record then begins, gets no key and no error (#6050)', async () => {
    vi.useFakeTimers()
    const t = setup('agy', { capture: async () => agyScreen('working-sent-now-1.6.3-110x40') })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(1)
    // agy's record of a message it reads ends the turn read so far and begins the next, while the agent works on.
    t.controller.onTurnEnded('s1')
    t.controller.onTurnStarted('s1', 'from a builder')
    t.controller.submit('s1', 'another', 'team:service:messages:B')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['from a builder', 'another'])
    for (const id of ['A', 'B']) expect(t.events(`team:service:messages:${id}`), id).toEqual(['queued', 'delivered', 'unknown typed_mid_turn'])
    for (const never of [t.sendKey, t.onError]) expect(never).not.toHaveBeenCalled()
    t.controller.forget('s1')
  })

  it('types two in a row at once, in order, the second\'s write after the first\'s', async () => {
    vi.useFakeTimers()
    const order: string[] = [], written: Array<() => void> = []
    const t = setup('claude', { inject: vi.fn((_target: string, text: string) => {
      order.push(`start ${text}`)
      return new Promise<boolean>(resolve => written.push(() => { order.push(`end ${text}`); resolve(true) }))
    }) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'one', 'team:service:messages:1')
    t.controller.submit('s1', 'two', 'team:service:messages:2')
    await vi.advanceTimersByTimeAsync(1)
    expect(order).toEqual(['start one'])
    written[0]()
    await vi.advanceTimersByTimeAsync(1)
    expect(order).toEqual(['start one', 'end one', 'start two'])
    written[1]()
    await vi.advanceTimersByTimeAsync(1)
    expect(order).toEqual(['start one', 'end one', 'start two', 'end two'])
    expect(t.events('team:service:messages:1')).toEqual(['queued', 'queued entered', 'delivered', 'unknown typed_mid_turn'])
    expect(t.events('team:service:messages:2')).toEqual(['queued', 'queued entered', 'delivered', 'unknown typed_mid_turn'])
    t.controller.forget('s1')
  })

  it('keeps one delivery awaiting its turn at a time when the turn ends before two waiting writes are typed', async () => {
    vi.useFakeTimers()
    let personWritten!: (ok: boolean) => void
    const t = setup('claude', { inject: vi.fn((_target: string, text: string) => text === 'person'
      ? new Promise<boolean>(resolve => { personWritten = resolve }) : Promise.resolve(true)) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'person')
    t.controller.submit('s1', 'one', 'team:service:messages:1')
    t.controller.submit('s1', 'two', 'team:service:messages:2')
    await vi.advanceTimersByTimeAsync(1)
    // The turn ends while the person's paste is under way: "one" is typed into an idle pane and awaits its own turn,
    // and "two" waits for it, never taking its place.
    t.controller.onTurnEnded('s1')
    personWritten(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['person', 'one'])
    expect(t.events('team:service:messages:1')).toEqual(['queued', 'delivered'])
    t.controller.onTurnStarted('s1', 'one')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['person', 'one', 'two'])
    expect(t.events('team:service:messages:1')).toEqual(['queued', 'delivered', 'started'])
    expect(t.events('team:service:messages:2')).toEqual(['queued', 'queued entered', 'delivered', 'unknown typed_mid_turn'])
    t.controller.forget('s1')
  })

  it('types the next one at once when the one ahead is refused before its paste, the turn still running', async () => {
    vi.useFakeTimers()
    let check!: (hold: string | null) => void
    const t = setup('claude', { beforeTeamWrite: vi.fn((_session: unknown, deliveryId?: string) => deliveryId === 'team:service:messages:1'
      ? new Promise<string | null>(resolve => { check = resolve }) : Promise.resolve(null)) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'one', 'team:service:messages:1')
    t.controller.submit('s1', 'two', 'team:service:messages:2')
    await vi.advanceTimersByTimeAsync(1)
    // Its mailbox took "one" back for the hook meanwhile: refused, nothing typed. "two" waited only for it.
    check('team_waiting_control')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['two'])
    expect(t.events('team:service:messages:1')).toEqual(['queued', 'rejected team_waiting_control'])
    expect(t.events('team:service:messages:2')).toEqual(['queued', 'queued entered', 'delivered', 'unknown typed_mid_turn'])
    t.controller.forget('s1')
  })

  it('settles a person\'s message typed just before it, awaiting its turn, as taken', async () => {
    vi.useFakeTimers()
    const said: string[] = []
    const t = setup('claude')
    t.controller.submit('s1', 'from the person', undefined, outcome => said.push(outcome))
    await vi.advanceTimersByTimeAsync(1)
    // Typed before the person's turn is seen to start: the pane took the person's message, its composer empty again.
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['from the person', 'from a builder'])
    t.controller.onTurnStarted('s1', 'from the person')
    await vi.advanceTimersByTimeAsync(1)
    expect(said).toEqual(['taken'])
    t.controller.forget('s1')
  })

  it('awaits its own turn when the running turn ends before it is typed', async () => {
    vi.useFakeTimers()
    let valid!: (ok: boolean) => void
    const t = setup('claude', { validateRuntime: vi.fn(() => new Promise<boolean>(resolve => { valid = resolve })) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(1)
    t.controller.onTurnEnded('s1')
    valid(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject).toHaveBeenCalledOnce()
    expect(t.events('team:service:messages:A')).toEqual(['queued', 'delivered'])
    t.controller.onTurnStarted('s1', 'from a builder')
    expect(t.events('team:service:messages:A')).toEqual(['queued', 'delivered', 'started'])
    t.controller.forget('s1')
  })

  it('is settled by the turn that starts while it is typed, not as the ended turn\'s follow-up', async () => {
    vi.useFakeTimers()
    let written!: (ok: boolean) => void
    const t = setup('claude', { inject: vi.fn(() => new Promise<boolean>(resolve => { written = resolve })) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject).toHaveBeenCalledOnce()
    t.controller.onTurnEnded('s1')
    t.controller.onTurnStarted('s1', 'someone else\'s prompt')
    written(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.events('team:service:messages:A')).toEqual(['queued', 'delivered', 'unknown prompt_mismatch'])
    t.controller.forget('s1')
  })

  it('still queues one for an engine that does not take typing mid-turn, and types it once the turn ends', async () => {
    vi.useFakeTimers()
    const t = setup('commandcode')
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(3_001)
    expect(t.inject).not.toHaveBeenCalled()
    t.controller.onTurnEnded('s1')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'from a builder', undefined, expect.any(Object))
    t.controller.forget('s1')
  })

  // The message waits for the turn, and the turn for the answer: refused behind the message, neither ever moved (#6068).
  describe.each(['commandcode', 'opencode'] as const)('%s asks something while messages wait for its turn', (engine) => {
    const asking = () => {
      vi.useFakeTimers()
      const t = setup(engine)
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'first')
      t.controller.submit('s1', 'second', 'team:service:messages:B')
      return t
    }

    it('gives the answer the pane at once, and types nothing into the question', async () => {
      const t = asking()
      const release = t.controller.acquireControl('s1', { forAnswer: true })
      expect(release).not.toBeNull()
      t.controller.submit('s1', 'third')
      await vi.advanceTimersByTimeAsync(3_001)
      release!()
      // The turn goes on, with another question in it say: still nothing.
      await vi.advanceTimersByTimeAsync(3_001)
      expect(t.inject).not.toHaveBeenCalled()
      t.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'first', undefined, expect.any(Object), undefined)
      t.controller.forget('s1')
    })

    it('types none while the answer goes in, the turn ending meanwhile, then each once and in order', async () => {
      const t = asking()
      const release = t.controller.acquireControl('s1', { forAnswer: true })!
      t.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.inject).not.toHaveBeenCalled()
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['first'])
      t.controller.onTurnStarted('s1', 'first')
      t.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.inject.mock.calls.map(([, text]) => text)).toEqual(['first', 'second'])
      t.controller.forget('s1')
    })

    it('still keeps everything that is no answer behind the messages', () => {
      const t = asking()
      expect(t.controller.acquireControl('s1')).toBeNull()
      expect(t.controller.acquireControl('s1', { duringTurn: true })).toBeNull()
      t.controller.forget('s1')
    })
  })

  it('waits while a control is held, and goes once it is given back, the turn still running', async () => {
    vi.useFakeTimers()
    const t = setup('claude')
    t.controller.setTurnOpen('s1', true)
    const release = t.controller.acquireControl('s1', { forAnswer: true })
    expect(release).not.toBeNull()
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(3_001)
    expect(t.inject).not.toHaveBeenCalled()
    release!()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'from a builder', undefined, expect.any(Object))
    expect(t.events('team:service:messages:A')).toEqual(['queued', 'queued entered', 'delivered', 'unknown typed_mid_turn'])
    t.controller.forget('s1')
  })

  it('waits while a cancel presses its key, and goes after it', async () => {
    vi.useFakeTimers()
    let pressed!: (ok: boolean) => void
    const keys: string[] = []
    const t = setup('claude', untilStopped({ sendKey: vi.fn((_target: string, key: string) => {
      keys.push(key)
      return key === 'Escape' ? new Promise<boolean>(resolve => { pressed = resolve }) : Promise.resolve(true)
    }) }))
    t.controller.setTurnOpen('s1', true)
    t.controller.cancel('s1')
    await vi.advanceTimersByTimeAsync(1)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.inject).not.toHaveBeenCalled()
    pressed(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(keys).toEqual(['Escape'])
    expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'from a builder', undefined, expect.any(Object))
    t.controller.forget('s1')
  })

  it.each(['permission_open', 'popup_open'])('is refused, never typed, while Claude Code shows %s mid-turn', async reason => {
    vi.useFakeTimers()
    const t = setup('claude', { inject: vi.fn(async () => held(reason)) })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from a builder', 'team:service:messages:A')
    await vi.advanceTimersByTimeAsync(10_000)
    // The host read the dialog and wrote nothing; no Enter follows into it.
    expect(t.inject).toHaveBeenCalledOnce()
    expect(t.sendKey).not.toHaveBeenCalled()
    expect(t.events('team:service:messages:A')).toEqual(['queued', `rejected ${reason}`])
    // An Agent Messages turn is automatic: its mailbox hears of the refusal, no person is told.
    expect(t.onError).not.toHaveBeenCalled()
    t.controller.forget('s1')
  })
})

// #4843: after #4836 a delivery that is not Agent Messages' (the orchestrator's, the lamp's, a reply's, an agent browser's
// notice) was typed into a working Claude Code's or Codex's composer as it stood, a person's draft included, and the two
// were sent together. A delivery waits for an empty box: the core's write refuses it, nothing written, while the box
// holds a draft (`box_not_empty`), and it is asked again every second, up to three minutes.
describe('a delivery never typed into a person\'s draft', () => {
  afterEach(() => vi.useRealTimers())

  const draftHold: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
  const draftGivenUp = 'A message was not typed: your draft stayed in the prompt.'
  /** The app's messages here mark its puts (#6217): only such a message waits for a draft. */
  const marked = { client: 'identity-phone' }

  interface Run {
    clock: number
    draft: boolean
    sleeps: number[]
    screen: string
  }

  function setup(engine: 'claude' | 'cursor' | 'commandcode', slept: (run: Run) => void = () => {},
    extra: Pick<SessionInputDeps, 'readLastPrompt' | 'moveGate' | 'capture' | 'computerName'> = {}) {
    const run: Run = { clock: 0, draft: true, sleeps: [], screen: '→ \nAuto' }
    const onDelivery = vi.fn(), onError = vi.fn(), order: string[] = []
    // The core's write (core/input.ts): a delivery is refused, nothing written, while the box holds a draft.
    const inject = vi.fn(async (_target: string, text: string, holds?: 'delivery' | 'person'): Promise<boolean | TerminalActionResult> => {
      if (holds && run.draft) return draftHold
      order.push(`write ${text}`)
      return true
    })
    const sendKey = vi.fn(async (_target: string, key: string) => {
      order.push(`key ${key}`)
      if (key === 'C-u') { run.draft = false; run.screen = '→ \nAuto' }
      return true
    })
    const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(engine), validateRuntime: async () => true, inject: sayingTaken(() => controller, inject), sendKey, onError, onDelivery,
      capture: async () => run.screen,
      now: () => run.clock,
      sleep: async (ms) => { run.sleeps.push(ms); run.clock += ms; slept(run) },
      ...extra,
    })
    const events = (deliveryId: string) => onDelivery.mock.calls.map(([event]) => event)
      .filter(event => event.deliveryId === deliveryId).map(event => event.reason ? `${event.state} ${event.reason}` : event.state)
    return { run, controller, inject, sendKey, onError, events, order }
  }

  it.each([['the orchestrator', 'orchestrator-1'], ['the lamp', 'device-1']])(
    '%s: held over a draft in a working Claude Code, nothing typed, then typed at the next read once the box is empty',
    async (_from, deliveryId) => {
      let whileHeld: unknown
      const t = setup('claude', (run) => {
        if (run.sleeps.length < 5) return
        whileHeld = { writes: t.inject.mock.calls.length, typed: [...t.order], events: t.events(deliveryId), errors: t.onError.mock.calls.length }
        run.draft = false
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from outside', deliveryId)
      await vi.waitFor(() => expect(t.events(deliveryId)).toEqual(['queued', 'delivered', 'unknown typed_mid_turn']))
      // Asked every second while the draft was there, nothing typed, no key pressed, nobody told.
      expect(whileHeld).toEqual({ writes: 5, typed: [], events: ['queued'], errors: 0 })
      expect(t.run.sleeps).toEqual([1_000, 1_000, 1_000, 1_000, 1_000])
      expect(t.inject).toHaveBeenCalledTimes(6)
      expect(t.inject.mock.calls.every(([, text, holds]) => text === 'from outside' && holds === 'delivery')).toBe(true)
      expect(t.order).toEqual(['write from outside'])
      t.controller.forget('s1')
    })

  it('gives a delivery up as draft_open when the draft stays three minutes, nothing typed, and tells the person', async () => {
    const t = setup('claude')
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.waitFor(() => expect(t.events('orchestrator-1')).toEqual(['queued', 'rejected draft_open']))
    expect(t.run.clock).toBe(180_000)
    expect(t.run.sleeps.every((ms) => ms === 1_000)).toBe(true)
    expect(t.order).toEqual([])
    expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', draftGivenUp)
    t.controller.forget('s1')
  })

  // An agent browser's notice is tried three times, and an orchestrator may send several: each given up over the same
  // draft told the person again, the dial included.
  it('tells the person once per draft, however many deliveries it holds', async () => {
    const t = setup('claude')
    t.controller.setTurnOpen('s1', true)
    for (const id of ['agent-browser-1', 'agent-browser-2']) {
      t.controller.submit('s1', 'from outside', id)
      await vi.waitFor(() => expect(t.events(id)).toEqual(['queued', 'rejected draft_open']))
    }
    expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', draftGivenUp)
    // The person sent that draft; a new one holds the next.
    t.controller.onTurnStarted('s1', 'my own words')
    t.controller.submit('s1', 'from outside', 'agent-browser-3')
    await vi.waitFor(() => expect(t.events('agent-browser-3')).toEqual(['queued', 'rejected draft_open']))
    expect(t.onError).toHaveBeenCalledTimes(2)
    t.controller.forget('s1')
  })

  // `harness reply`'s deadline takes its words back, and the orchestrator its message: one waiting for a draft to leave the
  // box was written nowhere, and was refused as one being written, then typed up to three minutes after its caller had
  // been told it was not.
  it('takes back a delivery waiting for an empty box, typed nowhere, and the next write goes', async () => {
    let cancelled: boolean | undefined
    const t = setup('claude', (run) => {
      if (run.sleeps.length !== 2) return
      cancelled = t.controller.cancelDelivery('orchestrator-1')
      // The person's own message waits for a box read empty too (#6217): they cleared their draft.
      run.draft = false
      t.controller.submit('s1', 'from the app', undefined, undefined, marked)
    })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.waitFor(() => expect(t.order).toEqual(['write from the app']))
    expect(cancelled).toBe(true)
    expect(t.events('orchestrator-1')).toEqual(['queued', 'rejected cancelled'])
    expect(t.run.sleeps).toEqual([1_000, 1_000])
    expect(t.onError).not.toHaveBeenCalled()
    t.controller.forget('s1')
  })

  // An engine that takes no typing mid-turn is typed into between turns. The person sending their draft from the terminal
  // empties the box and starts a turn: a delivery held for that draft was typed into the turn at its next read.
  it('lets the turn the person\'s draft starts run, on an engine that takes no typing mid-turn, and is typed after it', async () => {
    const t = setup('commandcode', (run) => {
      if (run.sleeps.length !== 2) return
      run.draft = false
      t.controller.onTurnStarted('s1', 'my own words')
    })
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.waitFor(() => {
      expect(t.run.sleeps).toHaveLength(2)
      expect(t.controller.waitsForPane('s1')).toBe(false)
    })
    expect(t.order).toEqual([])
    expect(t.events('orchestrator-1')).toEqual(['queued'])
    t.controller.onTurnEnded('s1')
    await vi.waitFor(() => expect(t.order).toEqual(['write from outside']))
    expect(t.events('orchestrator-1')).toEqual(['queued', 'delivered'])
    t.controller.forget('s1')
  })

  it('types a delivery into an empty box at once', async () => {
    const t = setup('claude')
    t.run.draft = false
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.waitFor(() => expect(t.events('orchestrator-1')).toEqual(['queued', 'delivered', 'unknown typed_mid_turn']))
    expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'from outside', 'delivery', expect.any(Object))
    expect(t.run.sleeps).toEqual([])
    t.controller.forget('s1')
  })

  // #6217: a person's message from an app was typed into the box as it stood, and sent with the draft there as one prompt
  // (real Claude Code, Codex and agy, 9 of 9). It waits for the box to be emptied as a delivery does, the app told why once.
  describe('a person\'s message from an app over a prompt half typed on the computer', () => {
    const waiting = 'Waiting: a prompt is half typed on the computer.'
    const notSent = 'Not sent. A prompt is half typed on the computer.'
    const told = (log: string[], name: string): MessageReceipt => Object.assign(
      vi.fn((outcome: string, words?: string) => { log.push(words ? `${name} ${outcome}: ${words}` : `${name} ${outcome}`) }),
      { waits: vi.fn((words: string) => { log.push(`${name} waits: ${words}`) }) })

    it('waits, nothing typed, the app told once, and is typed once the box is empty', async () => {
      const log: string[] = []
      let whileHeld: unknown
      const t = setup('claude', (run) => {
        if (run.sleeps.length < 5) return
        whileHeld = { typed: [...t.order], log: [...log], errors: t.onError.mock.calls.length }
        run.draft = false
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(t.order).toEqual(['write from the app']))
      expect(whileHeld).toEqual({ typed: [], log: [`m1 waits: ${waiting}`], errors: 0 })
      expect(t.inject.mock.calls.every(([, , holds]) => holds === 'person')).toBe(true)
      expect(t.run.sleeps).toEqual([1_000, 1_000, 1_000, 1_000, 1_000])
      t.controller.forget('s1')
    })

    // Held, the key that empties the box would take the message out of it too, before its Enter.
    it('goes once the box is empty and no key of theirs came for a second', async () => {
      const t = setup('claude', (run) => {
        if (run.sleeps.length >= 2) run.draft = false
        if (run.sleeps.length <= 4) t.controller.personTyped('h1')
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told([], 'm1'), marked)
      await vi.waitFor(() => expect(t.order).toEqual(['write from the app']))
      expect(t.run.sleeps).toHaveLength(5)
      t.controller.forget('s1')
    })

    // The lease's wait is for the lease: a long wait for the box used it up, and one refusal then ended the message.
    it('waited for the box longer than for a lease, then one lease refused: tried again, and typed', async () => {
      const log: string[] = []
      const t = setup('claude', (run) => { if (run.sleeps.length === 30) run.draft = false })
      const write = t.inject.getMockImplementation()!
      let refused = 0
      t.inject.mockImplementation(async (...args) => t.run.draft || refused++ ? write(...args)
        : { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(t.order.length + log.length).toBeGreaterThan(1))
      expect({ order: t.order, log }).toEqual({ order: ['write from the app'], log: [`m1 waits: ${waiting}`] })
      t.controller.forget('s1')
    })

    it('names the computer the person knows', async () => {
      const log: string[] = []
      const t = setup('claude', (run) => { run.draft = run.sleeps.length < 2 }, { computerName: () => 'Studio' })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(t.order).toEqual(['write from the app']))
      expect(log[0]).toBe('m1 waits: Waiting: a prompt is half typed on Studio.')
      t.controller.forget('s1')
    })

    // Each counts its wait from when it was sent, the ones behind the first too, and each is told as it is sent.
    it('three over one draft: each told at once, each given up three minutes after it was sent, nothing typed', async () => {
      const log: string[] = []
      const t = setup('claude', (run) => {
        if (run.sleeps.length === 1) t.controller.submit('s1', 'second', undefined, told(log, 'm2'), marked)
        if (run.sleeps.length === 2) t.controller.submit('s1', 'third', undefined, told(log, 'm3'), marked)
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'first', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(log.filter(line => !line.includes('waits'))).toHaveLength(3))
      expect(log).toEqual([`m1 waits: ${waiting}`, `m2 waits: ${waiting}`, `m3 waits: ${waiting}`,
        `m1 held: ${notSent}`, `m2 held: ${notSent}`, `m3 held: ${notSent}`])
      expect(t.run.clock).toBe(182_000)
      expect(t.order).toEqual([])
      expect(t.onError.mock.calls).toEqual([['s1', notSent], ['s1', notSent], ['s1', notSent]])
      t.controller.forget('s1')
    })

    it('an answer while it waits takes the pane, and the message goes after it into the emptied box', async () => {
      const log: string[] = []
      let release: (() => void) | null = null
      const t = setup('claude', (run) => {
        if (run.sleeps.length === 2) release = t.controller.acquireControl('s1', { forAnswer: true })
        if (run.sleeps.length === 4) { t.order.push('answered'); release?.(); run.draft = false }
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(t.order).toEqual(['answered', 'write from the app']))
      expect(release).not.toBeNull()
      expect(log).toEqual([`m1 waits: ${waiting}`])
      t.controller.forget('s1')
    })

    it('a move to another computer while it waits: refused, never typed', async () => {
      const log: string[] = []
      let moved = false
      const t = setup('claude', (run) => { if (run.sleeps.length === 2) moved = true }, { moveGate: new MoveGate(() => moved) })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(log).toHaveLength(2))
      expect(log[1]).toMatch(/^m1 held/)
      expect(t.order).toEqual([])
      t.controller.forget('s1')
    })

    // Cursor is typed into between turns only: the person sent their draft, and the message goes once that turn ends.
    it('a turn begun while it waits, on an engine typed into between turns: it goes once that turn ends', async () => {
      vi.useFakeTimers()
      const log: string[] = []
      const t = setup('cursor', (run) => {
        if (run.sleeps.length !== 2) return
        run.draft = false
        run.screen = '→ \nAuto'
        t.controller.onTurnStarted('s1', 'my own words')
      })
      t.run.screen = '→ my own words\nAuto'
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.order).toEqual([])
      t.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.order).toEqual(['write from the app'])
      expect(log[0]).toBe(`m1 waits: ${waiting}`)
      expect(log.filter(line => line.includes('waits'))).toHaveLength(1)
      t.controller.forget('s1')
    })

    // Builder09's read: its three minutes ran from the send, through the turn it was queued behind. On an engine typed into
    // between turns only, one sent into a turn over three minutes long had none left when that turn ended.
    it.each(['cursor', 'commandcode'] as const)('%s: queued behind a turn of four minutes, a draft there 3 s after it: typed once it leaves', async (engine) => {
      const log: string[] = []
      const t = setup(engine, (run) => { if (run.sleeps.length === 3) { run.draft = false; run.screen = '→ \nAuto' } })
      t.run.screen = '→ my own words\nAuto'
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      t.run.clock += 240_000
      t.controller.onTurnEnded('s1')
      await vi.waitFor(() => expect(t.order.at(-1)).toBe('write from the app'))
      expect(log).toEqual([`m1 waits: ${waiting}`])
      t.controller.forget('s1')
    })

    it('a pane not ready after a turn of four minutes it was queued behind: typed once ready, as before', async () => {
      const log: string[] = []
      const notReady: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: OPENCLAW_NOT_READY }
      const t = setup('cursor')
      t.run.draft = false
      t.inject.mockImplementation(async (_target, text) => {
        if (t.run.sleeps.length < 3) return notReady
        t.order.push(`write ${text}`)
        return true
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      t.run.clock += 240_000
      t.controller.onTurnEnded('s1')
      await vi.waitFor(() => expect(t.order).toEqual(['write from the app']))
      expect(log).toEqual([])
      t.controller.forget('s1')
    })

    // A write that throws ends its wait: the next message is not told it waits for a box nobody saw hold anything.
    it('a write that throws while it waits: the next message is told nothing of a wait', async () => {
      const log: string[] = []
      const t = setup('claude')
      let calls = 0
      t.inject.mockImplementation(async (_target, text) => {
        calls++
        if (calls === 1) return { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
        if (calls === 2) throw new Error('the pane went away')
        t.order.push(`write ${text}`)
        return true
      })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'from the app', undefined, told(log, 'm1'), marked)
      await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2))
      await vi.waitFor(() => expect(log.some(line => line.startsWith('m1 ') && !line.includes('waits'))).toBe(true))
      t.controller.submit('s1', 'next', undefined, told(log, 'm2'), marked)
      await vi.waitFor(() => expect(t.order).toContain('write next'))
      expect(log.filter(line => line.startsWith('m2 waits'))).toEqual([])
      t.controller.forget('s1')
    })

    it('the agent\'s first task is typed into the box as it stands, as before', async () => {
      const t = setup('claude')
      t.controller.submitFirstTask('s1', 'the first task')
      await vi.waitFor(() => expect(t.order).toEqual(['write the first task']))
      expect(t.inject).toHaveBeenCalledExactlyOnceWith('h1', 'the first task', undefined, expect.any(Object), undefined)
      t.controller.forget('s1')
    })
  })

  // Cursor keeps its last prompt on its `→` row after the turn. Before a delivery it pressed Ctrl+U blind, which wiped a
  // person's draft as well as that echo.
  it.each([['a draft of their own', 'my own words'], ['words added to the echo', 'hello, and one more thing']])(
    'Cursor: presses no Ctrl+U over %s, and waits for an empty box', async (_what, draft) => {
      vi.useFakeTimers()
      const t = setup('cursor')
      t.controller.onTurnStarted('s1', 'hello')
      t.controller.onTurnEnded('s1')
      t.run.screen = `→ ${draft}\nAuto`
      t.controller.submit('s1', 'from outside', 'orchestrator-1')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.events('orchestrator-1')).toEqual(['queued', 'rejected draft_open'])
      expect(t.sendKey).not.toHaveBeenCalled()
      expect(t.order).toEqual([])
      t.controller.forget('s1')
    })

  it('Cursor: clears its own echo of the last prompt with Ctrl+U, then types the delivery', async () => {
    vi.useFakeTimers()
    const t = setup('cursor')
    t.controller.onTurnStarted('s1', 'hello')
    t.controller.onTurnEnded('s1')
    // Drawn again after the turn's start, when its clear found an empty box.
    t.run.screen = '→ hello\nAuto'
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['key C-u', 'write from outside'])
    expect(t.run.sleeps).toEqual([])
    t.controller.forget('s1')
  })

  // #4850: a person's own message from the app went by the other path and still pressed Ctrl+U blind, wiping a draft they
  // were typing in the terminal. It clears the echo alone, as a delivery does, and waits for a draft as one does (#6217).
  it('Cursor: a person\'s message presses no Ctrl+U over their draft, and waits for an empty box', async () => {
    vi.useFakeTimers()
    const t = setup('cursor')
    t.controller.onTurnStarted('s1', 'hello')
    t.controller.onTurnEnded('s1')
    t.run.screen = '→ my own words\nAuto'
    t.controller.submit('s1', 'from the app', undefined, undefined, marked)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual([])
    expect(t.sendKey).not.toHaveBeenCalled()
    t.controller.forget('s1')
  })

  // An older app's message is typed as on 0.7.98, onto the draft, and its Ctrl+U still clears only the echo (#4850).
  it('an unmarked Cursor message over a draft presses no Ctrl+U and is typed after it', async () => {
    vi.useFakeTimers()
    const t = setup('cursor')
    t.controller.onTurnStarted('s1', 'hello')
    t.controller.onTurnEnded('s1')
    t.run.screen = '→ my own words\nAuto'
    t.controller.submit('s1', 'from the app')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['write from the app'])
    expect(t.sendKey).not.toHaveBeenCalled()
    expect(t.inject.mock.calls.map(([, , holds]) => holds)).toEqual([undefined])
    t.controller.forget('s1')
  })

  it('Cursor: a person\'s message clears the echo of the last prompt with Ctrl+U, then is typed', async () => {
    vi.useFakeTimers()
    const t = setup('cursor')
    t.controller.onTurnStarted('s1', 'hello')
    t.controller.onTurnEnded('s1')
    t.run.screen = '→ hello\nAuto'
    t.controller.submit('s1', 'from the app')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['key C-u', 'write from the app'])
    t.controller.forget('s1')
  })

  // #4857: after a restart no prompt was known, so the echo Cursor still showed was never cleared: the next message from
  // the app was typed onto it, and a delivery read it as a draft and was refused three minutes later. The prompt it echoes
  // is the transcript's last, read once.
  it('Cursor, after a restart: a person\'s message clears the echo of the transcript\'s last prompt, then is typed', async () => {
    vi.useFakeTimers()
    const read = vi.fn(async () => 'hello')
    const t = setup('cursor', undefined, { readLastPrompt: read })
    t.run.screen = '→ hello\nAuto'
    t.controller.submit('s1', 'from the app')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['key C-u', 'write from the app'])
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 's1' }))
    t.controller.forget('s1')
  })

  it('Cursor, after a restart: a delivery clears the echo of the transcript\'s last prompt, then is typed', async () => {
    vi.useFakeTimers()
    const t = setup('cursor', undefined, { readLastPrompt: async () => 'hello' })
    t.run.screen = '→ hello\nAuto'
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['key C-u', 'write from outside'])
    expect(t.events('orchestrator-1')).toEqual(['queued', 'delivered'])
    expect(t.run.sleeps).toEqual([])
    t.controller.forget('s1')
  })

  it('Cursor, after a restart: presses no Ctrl+U over a draft other than the last prompt, read once', async () => {
    vi.useFakeTimers()
    const read = vi.fn(async () => 'hello')
    const t = setup('cursor', undefined, { readLastPrompt: read })
    t.run.screen = '→ my own words\nAuto'
    t.controller.submit('s1', 'from outside', 'orchestrator-1')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.events('orchestrator-1')).toEqual(['queued', 'rejected draft_open'])
    t.controller.submit('s1', 'from the app', undefined, undefined, marked)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual([])
    expect(t.sendKey).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledOnce()
    t.controller.forget('s1')
  })

  // Nothing read, nothing on the `→` row can be told from a draft: it waits as for one, the box untouched.
  it.each([['finds none', async () => null], ['fails', async () => { throw new Error('reader down') }]])(
    'Cursor, after a restart: presses no Ctrl+U when the transcript read %s', async (_how, read) => {
      vi.useFakeTimers()
      const t = setup('cursor', undefined, { readLastPrompt: read })
      t.run.screen = '→ hello\nAuto'
      t.controller.submit('s1', 'from the app', undefined, undefined, marked)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.order).toEqual([])
      expect(t.sendKey).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

  // A turn that starts while the transcript is read has the newer prompt: the read's older one is not kept over it.
  it('Cursor, after a restart: keeps the prompt of a turn that started during the read', async () => {
    vi.useFakeTimers()
    let answer!: (prompt: string) => void
    const t = setup('cursor', undefined, { readLastPrompt: () => new Promise<string>((resolve) => { answer = resolve }) })
    t.run.screen = '→ my own words\nAuto'
    t.controller.submit('s1', 'from the app', undefined, undefined, marked)
    await vi.advanceTimersByTimeAsync(0)
    t.controller.onTurnStarted('s1', 'hello')
    answer('older')
    await vi.advanceTimersByTimeAsync(1_000)
    t.controller.onTurnEnded('s1')
    t.run.screen = '→ hello\nAuto'
    // It waited over the draft, gave way to the turn, and clears that turn's echo.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.order).toEqual(['key C-u', 'write from the app'])
    t.controller.forget('s1')
  })

  // The read may take seconds (core/engines/readers.ts), and the screen's capture a moment: what the write checked before
  // them may no longer hold after them. The write still ends as it does without them.
  it.each([
    ['a person\'s message', 'is closed', 'the read', undefined],
    ['a delivery', 'is closed', 'the read', 'orchestrator-1'],
    ['a person\'s message', 'is refused by a host move', 'the read', undefined],
    ['a delivery', 'is refused by a host move', 'the read', 'orchestrator-1'],
    ['a person\'s message', 'is closed', 'the capture', undefined],
    ['a delivery', 'is closed', 'the capture', 'orchestrator-1'],
    ['a person\'s message', 'is refused by a host move', 'the capture', undefined],
    ['a delivery', 'is refused by a host move', 'the capture', 'orchestrator-1'],
  ])('Cursor, after a restart: %s presses no Ctrl+U when the agent %s during %s', async (_what, how, during, deliveryId) => {
    vi.useFakeTimers()
    let answer!: () => void, moved = false
    const pending = <T>(value: () => T) => new Promise<T>((resolve) => { answer = () => resolve(value()) })
    const t = setup('cursor', undefined, {
      readLastPrompt: during === 'the read' ? () => pending(() => 'hello') : async () => 'hello',
      ...(during === 'the capture' ? { capture: () => pending(() => t.run.screen) } : {}),
      moveGate: new MoveGate(() => moved),
    })
    t.run.screen = '→ hello\nAuto'
    t.controller.submit('s1', 'from the app', deliveryId)
    await vi.advanceTimersByTimeAsync(0)
    if (how === 'is closed') t.controller.forget('s1')
    else moved = true
    answer()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.sendKey).not.toHaveBeenCalled()
    expect(t.order).toEqual([])
    if (deliveryId) expect(t.events(deliveryId)).toEqual(['queued', how === 'is closed' ? 'rejected agent_gone' : 'rejected held'])
    t.controller.forget('s1')
  })

  // The clear of the echo once its turn starts read the row as holding the prompt anywhere in it, so words the person had
  // typed onto the echo, or a draft of theirs with the prompt inside, went with it.
  it.each([['words added to the echo', 'hello, and one more thing'], ['a draft with the prompt inside', 'say hello again']])(
    'Cursor: a turn\'s start presses no Ctrl+U over %s', async (_what, draft) => {
      vi.useFakeTimers()
      const t = setup('cursor')
      t.run.screen = `⠰ Working\n\n→ ${draft}\nAuto`
      t.controller.onTurnStarted('s1', 'hello')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.order).toEqual([])
      t.controller.forget('s1')
    })

  // A prompt longer than the pane's row wraps onto the next; inside a word (a long path or link), the pane read put a space
  // there, so the exact check never matched its own echo and the next message was typed onto it.
  it.each([['at a space', 'hello\nworld'], ['inside a word', 'hello wo\nrld']])(
    'Cursor: a turn\'s start clears its prompt\'s echo wrapped %s', async (_where, echo) => {
      vi.useFakeTimers()
      const t = setup('cursor')
      t.run.screen = `⠰ Working\n\n→ ${echo}\nAuto`
      t.controller.onTurnStarted('s1', 'hello world')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.order).toEqual(['key C-u'])
      t.controller.forget('s1')
    })
})

describe('optional lamp delivery preserves legacy behavior', () => {
  afterEach(() => vi.useRealTimers())

  it.each(['turn delivery', 'control delivery', 'control message'] as const)(
    'keeps a drained %s ahead of a new person message through the entire write', async kind => {
      const checks: Array<(valid: boolean) => void> = []
      const typed: string[] = []
      // A delivery waits for a turn only on an engine that does not take typing mid-turn (#4836).
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session(kind === 'turn delivery' ? 'commandcode' : 'claude'),
        validateRuntime: () => new Promise<boolean>(resolve => checks.push(resolve)),
        inject: async (_target, text) => { typed.push(text); return true },
        sendKey: async () => true, onError: vi.fn(),
      })
      try {
        let release: (() => void) | null = null
        if (kind === 'turn delivery') controller.setTurnOpen('s1', true)
        else release = controller.acquireControl('s1')
        controller.submit('s1', 'queued first', kind === 'control message' ? undefined : 'feature:queued')
        expect(checks).toHaveLength(0)
        if (kind === 'turn delivery') controller.onTurnEnded('s1')
        else release!()
        expect(checks).toHaveLength(1)

        controller.submit('s1', 'person second')
        // Validation belongs to a write too: it may wait while the first paste/Enter is being prepared.
        expect(checks).toHaveLength(1)
        checks[0]!(true)
        await vi.waitFor(() => expect(checks).toHaveLength(2))
        expect(typed).toEqual(['queued first'])
        checks[1]!(true)
        await vi.waitFor(() => expect(typed).toEqual(['queued first', 'person second']))
      } finally {
        controller.forget('s1')
        for (const settle of checks) settle(false)
      }
    })

  it('keeps untracked Claude submits out of the new lamp queue, writing them one after another', async () => {
    // Not held for the turn — Claude takes typing while it works — but never two writes into the pane at
    // once: the second waits for the first's paste, not for the first's turn.
    const validations: Array<(valid: boolean) => void> = []
    const inject = vi.fn(async (_target: string, _text: string) => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'),
      validateRuntime: () => new Promise<boolean>(resolve => validations.push(resolve)),
      inject, sendKey: async () => true, onError: vi.fn(),
    })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'first local prompt')
    controller.submit('s1', 'second local prompt')
    expect(validations).toHaveLength(1)
    validations[0](true)
    await vi.waitFor(() => expect(validations).toHaveLength(2))
    expect(inject.mock.calls.map(([, text]) => text)).toEqual(['first local prompt'])
    validations[1](true)
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(2))
    expect(inject.mock.calls.map(([, text]) => text)).toEqual(['first local prompt', 'second local prompt'])
    controller.forget('s1')
  })

  it('writes messages that arrive together in the order they arrived, whichever check finishes first', async () => {
    const checks: Array<(valid: boolean) => void> = []
    const inject = vi.fn(async (_target: string, _text: string) => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('codex'),
      validateRuntime: () => new Promise<boolean>(resolve => checks.push(resolve)),
      inject, sendKey: async () => true, onError: vi.fn(),
    })
    for (const text of ['one', 'two', 'three']) controller.submit('s1', text)
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(checks.length).toBe(i + 1))
      checks[i](true)
    }
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(3))
    expect(inject.mock.calls.map(([, text]) => text)).toEqual(['one', 'two', 'three'])
    // A write that fails does not hold up the ones behind it.
    const failing = vi.fn(async (_target: string, text: string) => { if (text === 'bad') throw new Error('pane gone'); return true })
    const next = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('codex'), validateRuntime: async () => true,
      inject: failing, sendKey: async () => true, onError: vi.fn() })
    next.submit('s1', 'bad')
    next.submit('s1', 'good')
    await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(2))
    controller.forget('s1')
    next.forget('s1')
  })

  it('keeps native control available during untracked runtime validation', async () => {
    let resolve!: (valid: boolean) => void
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'),
      validateRuntime: () => new Promise<boolean>(done => { resolve = done }),
      inject: async () => true, sendKey: async () => true, onError: vi.fn(),
    })
    controller.submit('s1', 'local prompt')
    const release = controller.acquireControl('s1')
    expect(release).not.toBeNull()
    release?.()
    resolve(false)
    await Promise.resolve()
    controller.forget('s1')
  })

  // Claude Code 2.1.358 keeps asking at Ctrl-C, and closes its permission or question at Esc, which ends the turn (#6141).
  // agy does the same.
  // One way for every engine that declares its Stop (#6216), on real screens of Claude Code 2.1.358 and Antigravity 1.6.3 as a
  // Stop came and a second after its key. Codex's own cases follow.
  describe('a Stop on Claude Code and Antigravity', () => {
    const shot = (engine: 'claude' | 'agy', name: string) =>
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', engine, '__fixtures__', name), 'utf8')
    const claude = (name: string) => shot('claude', `${name}-2.1.358-80x24.txt`), agy = (name: string) => shot('agy', `${name.replace(/-(?=\d+x)/, '-1.6.3-')}.txt`)
    afterEach(() => vi.useRealTimers())
    type Pane = { screen: string | null }
    /** An engine whose keys do what [key] says to its pane. */
    const stopping = (engine: 'claude' | 'agy', screen: string | null, key: (pane: Pane, key: string, t: SessionInputController) => void = () => {}, over: Partial<SessionInputDeps> = {}) => {
      vi.useFakeTimers()
      const pane: Pane = { screen }, keys: string[] = [], onError = vi.fn(), at: number[] = [], begun = Date.now(), ended = vi.fn(async () => {})
      let reads = 0
      const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session(engine), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, pressed, allowed) => {
          if (allowed && !allowed()) return false
          keys.push(pressed); at.push(Date.now() - begun); key(pane, pressed, controller); return true
        }, capture: async () => { reads++; return pane.screen }, onError, ...over })
      const stop = async (ms = 5_000) => { const stopped = controller.cancel('s1', ended); await vi.advanceTimersByTimeAsync(ms); return stopped }
      return { controller, pane, keys, at, onError, ended, stop, reads: () => reads }
    }

    // #6141, #6144: Ctrl-C leaves them open, and Esc closes them with the turn.
    it.each([
      ['a permission', 'stop-permission-2.1.358-80x24.txt'],
      ['a described permission', 'permission-described-2.1.357-80x24.txt'],
      ['a question', 'question-2opt-2.1.339-60x13.txt'],
      ['a permission under its scrolled view', 'scrolled-permission-up-2.1.358-80x24.txt'],
      ['a permission under its scrolled view, in a light theme', 'scrolled-permission-up-light-2.1.358-80x24.txt'],
      // Its own keys go into the box (#6173); Esc closes it with the turn, and the words stay.
      ['a permission over words in the box', 'draft-permission-2.1.358-80x24.txt', 'stop-draft-permission-ended'],
      ['a question over words in the box', 'draft-question-2.1.358-80x24.txt', 'stop-draft-question-ended'],
    ])('presses Esc, once and at once, on Claude Code asking %s', async (_what, name, after = 'stop-permission-esc') => {
      const t = stopping('claude', shot('claude', name), (pane) => { pane.screen = claude(after) })
      expect(await t.stop()).toBe(true)
      expect([t.keys, t.at]).toEqual([['Escape'], [0]])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Whether to resume a long idle conversation (#6257): no turn runs, its Esc resumes, and so does a second Ctrl-C. A turn
    // the restart cut short may read open by the record.
    it.each([['80x24', false], ['80x9', false], ['ctrl-c-2.1.358-80x24', false], ['80x24', true]])('presses nothing at two quick Stops on the question on resuming (%s, its record open: %s)', async (size, open) => {
      const t = stopping('claude', shot('claude', `idle-resume-${size.startsWith('ctrl') ? size : `2.1.358-${size}`}.txt`))
      if (open) t.controller.setTurnOpen('s1', true)
      await Promise.all([t.stop(), t.stop()])
      expect(t.keys).toEqual([])
    })

    // The old conversation stands right over it, its last words those of an agent at work or of another dialog.
    describe.each(['80x24', '80x9', '28x60'])('on that question at %s, under words of the conversation', (size) => {
      it.each([
        ['  Still running: 2 background tasks.'], ['  The row now says goal active.'], ['✻ Waiting for 1 background agent to finish'], ['✻ Working… (esc to interrupt)'],
        ['  Do you want to proceed?'], ['❯ Do you want to proceed?'], ['  Do you want to proceed?', '  ❯ 1. Yes', '    2. No'], ['  Enter to confirm · Esc to cancel'],
      ])('presses nothing, and it is still that question: %s', async (...said) => {
        const rows = shot('claude', `idle-resume-2.1.358-${size}.txt`).split('\n'), rule = rows.findLastIndex((row) => row.includes('────'))
        const over = [...rows.slice(0, rule - 1), ...said, '', ...rows.slice(rule)].join('\n')
        expect(await readInlineScreen(session('claude'), over)).toMatchObject({ messageHold: 'resume_open', question: { rows: [{ label: 'Resume' }, { label: 'Start a new conversation' }] } })
        const t = stopping('claude', over)
        await Promise.all([t.stop(), t.stop()])
        t.controller.setTurnOpen('s1', true)
        await t.stop()
        expect(t.keys).toEqual([])
      })
    })

    it.each([
      ['claude', 'words in the box', claude('stop-draft'), claude('stop-draft-ended')],
      ['agy', 'words in the box', agy('working-draft-80x24'), agy('stopped-draft-80x24')],
      ['agy', 'a command at work', agy('working-tool-110x32'), agy('idle-after-cancel-110x32')],
      ['agy', 'a permission asked', agy('permission-80x30'), agy('idle-after-skip-110x52')],
      ['agy', 'a question asked', agy('question-110x32'), agy('idle-after-skip-110x52')],
    ] as const)('presses Esc once, and never Ctrl-C, on %s with a turn running and %s', async (engine, _what, before, after) => {
      const t = stopping(engine, before, (pane) => { pane.screen = after })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect([t.keys, t.at]).toEqual([['Escape'], [0]])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Esc closes the form alone and keeps the words: the turn goes on, and the next ends it.
    it('closes an MCP server\'s form over words in the box, then ends the turn', async () => {
      const t = stopping('claude', shot('claude', 'draft-mcp-form-2.1.358-80x24.txt'), (pane) => { pane.screen = claude(t.keys.length === 1 ? 'stop-draft' : 'stop-draft-ended') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Made from the capture: the last row at the edge is a turn's that ended before. A notice stands over the box (#6218).
    it('ends the turn at a permission over words, whatever its notice row says', async () => {
      const rows = shot('claude', 'draft-permission-effort-2.1.358-80x24.txt').split('\n'), foot = rows.findIndex((row) => row.includes('Send or clear your message'))
      for (const notice of [rows[foot + 1]!, '']) {
        const before = rows.with(4, '\u001b[38;5;246m✻\u001b[39m \u001b[38;5;246mCooked for 3s\u001b[39m').with(foot + 1, notice).join('\n')
        const t = stopping('claude', before, (pane) => { pane.screen = claude('stop-draft-permission-ended') })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
        expect(t.onError).not.toHaveBeenCalled()
      }
    })

    // The plan waits undrawn (#6222), and Esc turns it down. Made from the capture: the last row at the edge is a turn's before.
    it.each([['as it is drawn', false], ['under a row of the turn before', true]])('ends the turn at a plan behind words, %s', async (_what, before) => {
      const rows = shot('claude', 'draft-plan-effort-2.1.358-80x24.txt').split('\n'), at = rows.findIndex((row) => row.includes('Claude has a question'))
      expect(at).toBeGreaterThan(2)
      const drawn = before ? rows.with(at - 2, '\u001b[38;5;246m✻\u001b[39m \u001b[38;5;246mCooked for 3s\u001b[39m') : rows
      const t = stopping('claude', drawn.join('\n'), (pane, _key, controller) => { pane.screen = claude('stop-draft-plan-ended'); controller.onTurnEnded('s1', false, true) })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Made from the capture: the answer ends with the form's last row, in a colour as a code span is.
    it('presses nothing at rest under an answer that ends with that form\'s words', async () => {
      const said = '  \u001b[38;5;153mSend or clear your message to answer · ctrl+s to stash · esc to decline\u001b[39m'
      const rows = claude('stop-draft-ended').split('\n'), t = stopping('claude', rows.with(rows.findLastIndex((row) => row.includes('Interrupted')) + 1, said).join('\n'))
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual([])
    })

    it.each(['notice-2.1.358-80x24', 'notice-2.1.358-44x24', 'band-2.1.358-80x24'])('ends a turn whose view is scrolled up over words, more rows under it: %s', async (name) => {
      const t = stopping('claude', shot('claude', `stop-scrolled-draft-${name}.txt`), (pane, _key, controller) => {
        pane.screen = claude('stop-scrolled-draft-ended'); controller.onTurnEnded('s1', false, true)
      })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    it.each(['44x24', '32x24'])('presses nothing at rest over words, a hint cut on the row under the last turn, at %s', async (size) => {
      const t = stopping('claude', shot('claude', `stop-idle-draft-hint-2.1.358-${size}.txt`))
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Made from the captures. The engine wrote no line of the end: the sign of the turn is gone from where its screen drew it.
    describe('where the screen after the key can\'t say more than that the sign of its turn is gone', () => {
      const narrow = (row: string) => shot('claude', 'background-shell-2.1.357-42x24.txt').replace(/^.*Baked for .*$/m, row)
      const ended = shot('claude', 'background-shell-2.1.357-42x24.txt')
      it.each([
        ['its view scrolled up, the hint gone from the footer', claude('stop-scrolled'), claude('stop-scrolled-ended')],
        ['a narrow pane that cuts its footer', narrow('✻ Tidying… (4s · ↓ 5 tokens)'), ended],
      ])('it is over: %s', async (_what, before, after) => {
        const t = stopping('claude', before, (pane) => { pane.screen = after })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
        expect(t.onError).not.toHaveBeenCalled()
      })

      // The dialog the key met is the turn's own.
      const cut = claude('stop-permission-esc').replace(/^.*manual mode on.*$/m, '  ⏸ manual mode on · 1 shell · ← for ag…')
      it.each([
        ['a sub-agent\'s permission', shot('claude', 'permission-subagent-2.1.358-43x24.txt'), ended],
        ['a question', shot('claude', 'question-2opt-2.1.339-60x13.txt'), ended],
        ['a permission, its footer cut then', claude('stop-permission'), cut],
        ['a permission under its scrolled view', claude('scrolled-permission-up'), claude('stop-scrolled-ended')],
        ['a permission over words, its footer with no room', shot('claude', 'stop-narrow-permission-2.1.358-44x24.txt'), shot('claude', 'stop-narrow-permission-ended-2.1.358-44x24.txt')],
        ['a question over words, its footer with no room', shot('claude', 'stop-narrow-question-2.1.358-44x24.txt'), shot('claude', 'stop-narrow-question-ended-2.1.358-44x24.txt')],
      ])('it is over: %s', async (_what, before, after) => {
        const t = stopping('claude', before, (pane) => { pane.screen = after })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })

      // Over words the turn shows as soon as the form is closed, and the next key ends it.
      it('it is over once a form over words is closed and its turn stopped, its footer with no room', async () => {
        const [form, closed, over] = ['', '-closed', '-ended'].map((step) => shot('claude', `stop-narrow-form${step}-2.1.358-44x24.txt`))
        const t = stopping('claude', form!, (pane) => { pane.screen = t.keys.length === 1 ? closed! : over! })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape', 'Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })

      // Its Esc closes the form alone: the turn goes on.
      it('it is not over an MCP server\'s form, and says it didn\'t stop', async () => {
        const t = stopping('claude', claude('mcp-elicitation-form-text'), (pane) => { pane.screen = ended })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(false)
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
      })

      it('its sub-agents are, in a narrow pane too', async () => {
        const before = shot('claude', 'background-shell-subagent-2.1.357-34x24.txt')
        const t = stopping('claude', before, (pane) => { pane.screen = before.replace(/^.*Waiting for [^]*?finish.*$/m, '∷ Background agents stopped') })
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['C-c'])
        expect(t.onError).not.toHaveBeenCalled()
      })
    })

    // Made from the captures. Each hides the turn, or stands in its place: no sign of it is no sign of its end.
    describe('where the screen after the key hides the turn', () => {
      const rows = (capture: string) => capture.split('\n')
      const box = (capture: string) => rows(capture).findLastIndex((row) => row.includes('❯')) - 1
      const steps = rows(claude('stop-vim-ended')).map((row, at, all) => at < box(all.join('\n')) ? `  ◻ step ${at}` : row.replace('manual mode on', 'manual mode on · 1 shell · ← for ag…')).join('\n')
      const waits = claude('stop-subagents').replace(/Waiting for .*$/m, 'Waiting for 1 dynamic workflow to finish').replace(' · ↓ to manage', '')
      it.each([
        ['claude', 'nothing drawn', claude('stop-vim-insert'), ''],
        ['claude', 'its steps over a footer that is cut, a form closed', claude('stop-form'), steps],
        ['claude', 'a server to approve, a form closed', claude('stop-form'), shot('claude', 'mcp-approve-one-2.1.351-80x24.txt')],
        ['claude', 'a wait it doesn\'t know', claude('stop-draft'), waits],
        ['claude', 'its footer in vim\'s insert mode', claude('stop-scrolled'), claude('stop-scrolled').replace(/^.*⏸.*$/m, '  -- INSERT -- ⏸ manual mode on')],
        ['claude', 'its footer with sub-agents to manage', claude('stop-scrolled'), claude('stop-scrolled').replace('esc to interrupt', '↓ to manage')],
        ['agy', 'its list of models', agy('working-draft-80x24'), agy('model-picker-110x32')],
      ] as const)('%s, %s: no second key, and it says it didn\'t stop', async (engine, _what, before, after) => {
        const t = stopping(engine, before, (pane) => { pane.screen = after })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(false)
        expect(t.keys).toEqual(['Escape'])
        expect(t.ended).not.toHaveBeenCalled()
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', `${engine === 'agy' ? 'Antigravity' : 'Claude Code'} didn't stop. Stop it in its terminal.`)
      })

      it('it is over once the record told the end', async () => {
        const t = stopping('claude', claude('stop-draft'), (pane, _key, controller) => { pane.screen = waits; controller.onTurnEnded('s1', false, true) })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })

      it('a frame with nothing drawn passes, and the rest goes on as it does', async () => {
        const t = stopping('claude', claude('stop-vim-insert'), (pane) => {
          const normal = pane.screen === claude('stop-vim-insert'); pane.screen = ''
          setTimeout(() => { pane.screen = claude(normal ? 'stop-vim-normal' : 'stop-vim-ended') }, 250)
        })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape', 'Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })
    })

    // agy's Esc puts what waits in its queue back in the box, unsent, as Codex's Ctrl-C does: said the same (#6057), and no more
    // keys are pressed on words that wait. A teammate's is said at the person's next message.
    it.each([
      ['the person\'s', [undefined], 1], ['a teammate\'s', ['team:1'], 0], ['nobody\'s of Harness\'s', [], 0],
      ['the person\'s, a teammate\'s after it', [undefined, 'team:1'], 1], ['a teammate\'s, the person\'s after it', ['team:1', undefined], 1],
    ] as const)('presses Esc once on Antigravity with a message waiting, and says it waits in the box: %s', async (_whose, from, told) => {
      const back = vi.fn(), left = { ...nothingLeft(), back }
      const t = stopping('agy', agy('working-queued-80x24'), (pane) => { pane.screen = agy('stopped-queued-80x24') },
        { left, beforeTeamWrite: async () => null, injectTeam: async () => true })
      t.controller.setTurnOpen('s1', true)
      for (const [i, deliveryId] of from.entries()) {
        t.controller.submit('s1', `later ${i + 1}`, deliveryId)
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError.mock.calls.map(([, text]) => text)).toEqual(told ? [messageStillWaitsText('agy')] : [])
      const team = from.flatMap((deliveryId, i) => deliveryId ? [`later ${i + 1}`] : [])
      expect(back.mock.calls.map(([, texts]) => texts)).toEqual(team.length ? [team] : [])
      t.controller.forget('s1')
    })

    // Its key pressed, agy says it is being sent, and Esc still gives it back until the agent reads it.
    it('says the message waits in Antigravity\'s box where it was being sent as the Stop came', async () => {
      const t = stopping('agy', agy('working-sending-80x24'), (pane) => { pane.screen = agy('stopped-sending-80x24') })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'SLOW15 a queued note')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError.mock.calls.map(([, text]) => text)).toEqual([messageStillWaitsText('agy')])
      t.controller.forget('s1')
    })

    // Its Esc would put the waiting message over them, and they are lost.
    it('presses nothing on Antigravity with a message waiting and words in the box, and says where to go on', async () => {
      const t = stopping('agy', agy('working-sending-draft-80x24'))
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.keys).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Antigravity didn't stop: its prompt has unsent text. Clear it in its terminal, then press Stop again.")
      expect(t.ended).not.toHaveBeenCalled()
    })

    // Typed since the first Esc, which only closed a list or went to a mode of the box's.
    it('presses no second key on Antigravity once words stand in the box beside a waiting message', async () => {
      const t = stopping('agy', agy('working-sending-80x24'), (pane) => { pane.screen = agy('working-sending-draft-80x24') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.keys).toEqual(['Escape'])
    })

    // A command left running keeps agy's pane busy after its turn.
    it('says the message waits in Antigravity\'s box with a command left running too', async () => {
      const plain = (row: string) => row.replace(/\u001b\[[0-9;:]*m/g, '').trimEnd()
      const after = agy('background-waiting-130x40').split('\n').map((row) => plain(row) === '>' ? '> later' : row).join('\n')
      const t = stopping('agy', agy('working-queued-80x24'), (pane) => { pane.screen = after })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'later')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await t.stop()).toBe(true)
      expect(await readInlineScreen(session('agy'), t.pane.screen!)).toMatchObject({ busy: true, pane: { draft: true }, turn: { drawn: false } })
      expect(t.onError.mock.calls.map(([, text]) => text)).toEqual([messageStillWaitsText('agy')])
      t.controller.forget('s1')
    })

    it.each([
      ['claude', claude('stop-draft-ended')], ['claude', claude('stop-permission-esc')], ['claude', claude('stop-subagents-ended')],
      ['claude', shot('claude', 'background-shell-2.1.357-130x40.txt')], ['agy', agy('idle-first-110x32')], ['agy', agy('stopped-draft-80x24')],
      // A list a person opened with no turn running is theirs.
      ['agy', agy('popup-slash-110x32')],
    ] as const)('presses nothing on %s with no turn running, at one Stop or at ten', async (engine, screen) => {
      const t = stopping(engine, screen)
      for (let n = 0; n < 10; n++) await t.stop(100)
      expect(t.keys).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // The list takes the first Esc and keeps its words. Claude Code draws it over the turn, so the record alone says one runs.
    it.each([
      ['claude', claude('stop-list'), claude('stop-list-closed'), claude('stop-draft-ended')],
      ['agy', agy('working-list-80x24'), agy('working-list-closed-80x24'), agy('stopped-draft-80x24')],
    ] as const)('closes a list open over %s\'s box, reads again, and ends the turn', async (engine, open, closed, ended) => {
      const t = stopping(engine, open, (pane) => { pane.screen = pane.screen === open ? closed : ended })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
    })

    // Two Esc on an idle empty box open the rewind list.
    it('presses no second Esc when the turn ended as the list closed', async () => {
      const t = stopping('claude', claude('stop-list'), (pane, _key, controller) => {
        pane.screen = claude('stop-draft-ended')
        controller.onTurnEnded('s1')
      })
      t.controller.setTurnOpen('s1', true)
      await t.stop()
      expect(t.keys).toEqual(['Escape'])
    })

    // Its first Esc only leaves insert mode, which nothing on the screen need say: the turn is still drawn a while after.
    it('presses no second key where the turn ends right before it', async () => {
      const t = stopping('claude', claude('stop-draft'), undefined, { drain: async () => { if (t.keys.length) t.pane.screen = claude('stop-draft-ended') } })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    it('presses Esc again on a Claude Code in Vim\'s insert mode, whose first one left the turn running', async () => {
      const t = stopping('claude', claude('stop-vim-insert'), (pane) => { pane.screen = claude(pane.screen === claude('stop-vim-insert') ? 'stop-vim-normal' : 'stop-vim-ended') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.at[1]).toBeGreaterThanOrEqual(1_500)
      expect(t.onError).not.toHaveBeenCalled()
    })

    // An answer streaming: no spinner, and no hint in the footer. The record alone says that a turn runs.
    it.each([
      ['words in the box', ['stop-stream-draft', 'stop-stream-draft-ended']],
      ['Vim\'s insert mode', ['stop-stream-vim-insert', 'stop-stream-vim-normal', 'stop-stream-vim-ended']],
    ])('ends an answer of Claude Code that streams with %s', async (_what, screens) => {
      const t = stopping('claude', claude(screens[0]!), (pane) => { pane.screen = claude(screens[t.keys.length]!) })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(screens.slice(1).map(() => 'Escape'))
      expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
      expect(t.onError).not.toHaveBeenCalled()
      const idle = stopping('claude', claude(screens[0]!))
      expect(await idle.stop()).toBe(true)
      expect(idle.keys).toEqual([])
    })

    it('never tells an answer of Claude Code that still streams as ended', async () => {
      const t = stopping('claude', claude('stop-draft'), (pane) => { pane.screen = claude('stop-stream-draft') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.keys).toEqual(['Escape'])
      expect(t.ended).not.toHaveBeenCalled()
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
    })

    // Its first Esc answers the server, and the turn goes on.
    it('presses Esc again on Claude Code whose first one closed an MCP server\'s form', async () => {
      const t = stopping('claude', claude('stop-form'), (pane) => { pane.screen = claude(pane.screen === claude('stop-form') ? 'stop-draft' : 'stop-draft-ended') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Scrolled up with no hint in its footer, a turn at work looks as one that is over: only its record tells them apart.
    describe('with Claude Code\'s view scrolled up and no hint in its footer', () => {
      // Made from the captures: in vim's insert mode, which the first Esc leaves, and the hint is back.
      it('goes on by the turn once its screen shows it', async () => {
        const insert = claude('stop-scrolled').replace(/^.*⏸.*$/m, '  -- INSERT -- ⏸ manual mode on'), over = claude('stop-scrolled-ended')
        const t = stopping('claude', insert, (pane, _key, controller) => {
          pane.screen = pane.screen === insert ? claude('stop-scrolled') : over
          if (pane.screen === over) controller.onTurnEnded('s1', false, true)
        })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape', 'Escape'])
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
        expect(t.onError).not.toHaveBeenCalled()
      })

      // Made from the capture: an answer's own row that reads as a spinner.
      it('presses nothing where its record holds none open, whatever the conversation says', async () => {
        const t = stopping('claude', claude('stop-scrolled-draft-idle').replace(/^.*Done\.(?![^]*Done\.).*$/m, '  · Working…'))
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual([])
        expect(t.onError).not.toHaveBeenCalled()
      })

      it('presses Esc once for a turn its record holds open, over once the record says so', async () => {
        const t = stopping('claude', claude('stop-scrolled-draft'), (pane, _key, controller) => {
          pane.screen = claude('stop-scrolled-draft-ended')
          setTimeout(() => controller.onTurnEnded('s1', false, true), 300)
        })
        t.controller.setTurnOpen('s1', true)
        const stopped = t.controller.cancel('s1', t.ended)
        await vi.advanceTimersByTimeAsync(200)
        expect([t.keys, t.at, t.ended.mock.calls]).toEqual([['Escape'], [0], []])
        await vi.advanceTimersByTimeAsync(300)
        expect(await stopped).toBe(true)
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })

      it('presses no second key where its record tells no end, and says it didn\'t stop', async () => {
        const t = stopping('claude', claude('stop-scrolled-draft'))
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(false)
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
        expect(t.ended).not.toHaveBeenCalled()
      })

      it('presses nothing and says nothing where its record holds none open', async () => {
        const t = stopping('claude', claude('stop-scrolled-draft-idle'))
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual([])
        expect(t.onError).not.toHaveBeenCalled()
      })
    })

    it('presses three keys at most, the one for a list among them, then says it didn\'t stop', async () => {
      const t = stopping('claude', claude('stop-list'), (pane) => { pane.screen = claude('stop-list-closed') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop(10_000)).toBe(false)
      expect(t.keys).toEqual(['Escape', 'Escape', 'Escape'])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
      expect(t.ended).not.toHaveBeenCalled()
    })

    it('gives a slow end its time: one Esc where the turn is drawn for a second more', async () => {
      const t = stopping('claude', claude('stop-draft'), (pane) => { setTimeout(() => { pane.screen = claude('stop-draft-ended') }, 1_300) })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    // Claude Code sends its queued message at once: that turn is the person's, not the one the Stop met.
    it.each([['at once', 0], ['only once its record is read, before a second key', 60_000]] as const)(
      'leaves the queued message\'s turn alone, the stopped turn\'s end told %s', async (_when, late) => {
        const next = (controller: SessionInputController) => { controller.onTurnEnded('s1', false, true); controller.onTurnStarted('s1', 'the made-up note') }
        let pressed = false
        const t = stopping('claude', claude('stop-queued'), (pane, _key, controller) => {
          pane.screen = claude('stop-queued-next'); pressed = true
          if (!late) setTimeout(() => next(controller), 130)
        }, { drain: async () => { if (late && pressed) { pressed = false; next(t.controller) } } })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.onError).not.toHaveBeenCalled()
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true, next: true })
        // A Stop now is for that turn.
        t.pane.screen = claude('stop-draft')
        void t.stop(10)
        await vi.advanceTimersByTimeAsync(10)
        expect(t.keys).toEqual(['Escape', 'Escape'])
        t.controller.forget('s1')
      })

    // Taken as pressed, the agent was told as ended while it worked on.
    it('says it did not reach, and ends nothing, when its key was refused', async () => {
      const t = stopping('claude', claude('stop-draft'), undefined, { sendKey: async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED) })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', 'Stop did not reach this agent.')
      expect(t.ended).not.toHaveBeenCalled()
    })

    it('reads on after a key that may have gone in, and ends the turn once the screen says so', async () => {
      const pane = { screen: claude('stop-draft') }
      const t = stopping('claude', null, undefined, { capture: async () => pane.screen,
        sendKey: async () => { pane.screen = claude('stop-draft-ended'); return { state: 'unknown', dispatch: 'possibly_executed', reason: 'tmux key input' } } })
      t.controller.setTurnOpen('s1', true)
      await t.stop()
      expect(t.onError).not.toHaveBeenCalled()
      expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
    })

    it('says it didn\'t stop when its second key is refused, and not when that was as the turn ended', async () => {
      for (const ended of [false, true]) {
        let keys = 0
        const t = stopping('claude', claude('stop-vim-insert'), undefined, { sendKey: async () => {
          if (!keys++) { t.pane.screen = claude('stop-vim-normal'); return true }
          if (ended) t.controller.onTurnEnded('s1', false, true)
          return terminalActionNotStarted('terminal control revoked')
        } })
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(ended)
        expect(keys).toBe(2)
        expect(t.onError.mock.calls).toEqual(ended ? [] : [['s1', "Claude Code didn't stop. Stop it in its terminal."]])
        expect(t.ended).toHaveBeenCalledTimes(ended ? 1 : 0)
      }
    })

    describe('with its turn over and a sub-agent at work', () => {
      // Esc does nothing to it, and one Ctrl-C ends it; a second at an idle box would quit Claude Code.
      it('presses one Ctrl-C on Claude Code, whatever Stops come after, and tells its end', async () => {
        const t = stopping('claude', claude('stop-subagents'), (pane) => { setTimeout(() => { pane.screen = claude('stop-subagents-ended') }, 300) })
        // The core holds the turn open for its sub-agents.
        t.controller.setTurnOpen('s1', true)
        const both = [t.controller.cancel('s1', t.ended), t.controller.cancel('s1', t.ended)]
        await vi.advanceTimersByTimeAsync(3_000)
        await Promise.all(both)
        await t.stop(); await t.stop()
        expect(t.keys).toEqual(['C-c'])
        expect(t.ended.mock.calls[0]).toEqual([{ read: true }])
        expect(t.onError).not.toHaveBeenCalled()
      })

      it('presses one a Stop where it runs on, and says so', async () => {
        const t = stopping('claude', claude('stop-subagents'))
        expect(await t.stop(10_000)).toBe(false)
        expect(t.keys).toEqual(['C-c'])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
      })

      // The sub-agents' end can begin the lead's own turn, which that Ctrl-C did not end.
      it('says it didn\'t stop where the agent\'s own turn is drawn after the key', async () => {
        const t = stopping('claude', claude('stop-subagents'), (pane) => { pane.screen = claude('stop-draft') })
        expect(await t.stop(10_000)).toBe(false)
        expect(t.keys).toEqual(['C-c'])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code didn't stop. Stop it in its terminal.")
        expect(t.ended).not.toHaveBeenCalled()
      })

      // Ctrl-C only empties the box there.
      it('presses nothing with words in the box, and says where to go on', async () => {
        const t = stopping('claude', claude('stop-subagents-draft'))
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(false)
        expect(t.keys).toEqual([])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Claude Code's sub-agents still run: its prompt has unsent text. Clear it in its terminal, then press Stop again.")
      })

      // Neither key ends one, and a second does harm.
      it('presses nothing on Antigravity, and says where to go on', async () => {
        const t = stopping('agy', agy('background-helper-working-130x40'))
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(false)
        expect(t.keys).toEqual([])
        expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Antigravity's sub-agents can't be stopped from here. Stop them in its terminal.")
      })
    })

    // Its turn is open by its record, as it waits on its command: nothing is at work that a key ends.
    it('presses nothing and says nothing where only a command runs on in Antigravity\'s background', async () => {
      const t = stopping('agy', agy('background-waiting-130x40'))
      t.controller.setTurnOpen('s1', true)
      // Nor did it fail: a dial says a Stop that did.
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
      expect(t.ended).not.toHaveBeenCalled()
    })

    // What a dial says of its Stop is this answer: false only where the Stop did not do what was asked.
    it('answers that it did not fail where nothing goes on, or the agent has gone', async () => {
      const idle = stopping('claude', claude('stop-draft-ended'))
      expect(await idle.stop()).toBe(true)
      const gone = stopping('claude', claude('stop-draft'), undefined, { validateRuntime: async () => false })
      expect(await gone.stop()).toBe(true)
      expect([idle.keys, gone.keys]).toEqual([[], []])
    })

    it('answers a second Stop beside one that stops the turn as that one', async () => {
      const t = stopping('claude', claude('stop-draft'), (pane) => { pane.screen = claude('stop-draft-ended') })
      t.controller.setTurnOpen('s1', true)
      const both = Promise.all([t.controller.cancel('s1'), t.controller.cancel('s1')])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await both).toEqual([true, true])
      expect(t.keys).toEqual(['Escape'])
    })

    it('reads a screen it can\'t read a few times more, then says at once that it did not reach, and the next press is a fresh one', async () => {
      const t = stopping('claude', null, (pane) => { pane.screen = claude('stop-draft-ended') })
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop(500)).toBe(false)
      expect([t.keys, t.reads()]).toEqual([[], 5])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', 'Stop did not reach this agent.')
      t.pane.screen = claude('stop-draft')
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    it('presses its key once the screen can be read again, and reads on over one frame it can\'t after it', async () => {
      const t = stopping('claude', null, (pane) => { pane.screen = null; setTimeout(() => { pane.screen = claude('stop-draft-ended') }, 150) })
      setTimeout(() => { t.pane.screen = claude('stop-draft') }, 250)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Its end lost or late in the record, the agent stood as working on a screen that says otherwise, each Stop refused.
    it.each([
      ['claude', claude('stop-permission-esc')], ['agy', agy('idle-first-110x32')],
    ] as const)('ends a turn that only the record of %s holds open, its box empty, once it had its time to show', async (engine, screen) => {
      const t = stopping(engine, screen)
      t.controller.setTurnOpen('s1', true)
      const stopped = t.controller.cancel('s1', t.ended)
      await vi.advanceTimersByTimeAsync(1_400)
      expect(t.ended).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(500)
      expect(await stopped).toBe(true)
      expect(t.keys).toEqual([])
      expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Words in the box may hide the turn, and a dialog no Stop's key is known for may hold it.
    it.each([
      ['with words in the box', claude('stop-draft-ended')],
      // Made from the capture: an ending offered for them is dim, as its placeholder is.
      ['with words that end dim', claude('stop-permission-esc').replace(/^.*❯(?![^]*❯).*$/m, '❯\u00a0half a made-up sentence\u001b[2m and more\u001b[0m')],
      ['with something still at work', claude('stop-subagents-ended')],
      ['with a wait it doesn\'t know', claude('stop-subagents').replace(/Waiting for .*$/m, 'Waiting for 1 dynamic workflow to finish')],
      ['with a dialog in the box\'s place', shot('claude', 'cross-session-held-2.1.351-80x24.txt')],
    ])('says it did not reach, and ends nothing, where only the record holds a turn open %s', async (_what, screen) => {
      const t = stopping('claude', screen)
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.keys).toEqual([])
      expect(t.ended).not.toHaveBeenCalled()
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', 'Stop did not reach this agent.')
    })

    // Its end told, the turn's late end can't take what was sent meanwhile for its own.
    it('types what was sent meanwhile only once the end is told', async () => {
      const order: string[] = []
      const t = stopping('claude', claude('stop-draft'), (pane) => { pane.screen = claude('stop-draft-ended') }, { inject: async (_id, text) => { order.push(text); return true } })
      t.ended.mockImplementation(async () => { await new Promise((done) => setTimeout(done, 400)); order.push('told') })
      t.controller.setTurnOpen('s1', true)
      const stopped = t.controller.cancel('s1', t.ended)
      await vi.advanceTimersByTimeAsync(100)
      t.controller.submit('s1', 'after stop')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await stopped).toBe(true)
      expect(order).toEqual(['told', 'after stop'])
      t.controller.forget('s1')
    })

    // tmux's own scroll mode takes a key for itself: the Stop's leaves it first.
    it('has its key leave the terminal\'s scroll mode', async () => {
      const sendKey = vi.fn<SessionInputDeps['sendKey']>(async () => true)
      const t = stopping('claude', claude('stop-draft'), undefined, { sendKey })
      void t.stop(10)
      await vi.advanceTimersByTimeAsync(10)
      expect(sendKey).toHaveBeenCalledExactlyOnceWith('h1', 'Escape', expect.any(Function), true)
      t.controller.forget('s1')
    })
  })

  // Ctrl-C ends no turn of theirs, and quits an OpenCode whose box is empty. Their footer asks for a second Esc (#6216).
  describe.each([['opencode', 'OpenCode', '1.19.6'], ['kilo', 'Kilo', '7.11.3']] as const)('a Stop on %s', (engine, called, version) => {
    const shot = (name: string, size = '80x24') => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', engine, '__fixtures__', `${name}-${version}-${size}.txt`), 'utf8')
    afterEach(() => vi.useRealTimers())
    /** An engine whose screen goes on to the next of [after] at each key, 60 ms on, as it draws. */
    const stopping = (screen: string, after: Array<string | [string, string]> = [], row: Partial<RegisteredSession> = {}) => {
      vi.useFakeTimers()
      const keys: string[] = [], at: number[] = [], onError = vi.fn(), ended = vi.fn(async () => {}), begun = Date.now()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => ({ ...session(engine), ...row }), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, key, allowed) => {
          if (allowed && !allowed()) return false
          keys.push(key); at.push(Date.now() - begun)
          const next = after[keys.length - 1]
          if (typeof next === 'string') setTimeout(() => { screen = next }, 60)
          else if (next) next.forEach((frame, i) => setTimeout(() => { screen = frame }, 60 + 300 * i))
          return true
        }, capture: async () => screen, onError })
      const stop = async (ms = 6_000) => { const stopped = controller.cancel('s1', ended); await vi.advanceTimersByTimeAsync(ms); return stopped }
      return { controller, keys, at, onError, ended, stop }
    }

    it.each([['words in the box', 'working-draft'], ['an empty box', 'working']])('presses Esc, and Esc again at once as its footer asks, with %s', async (_what, name) => {
      const t = stopping(shot(name), [shot('again-draft'), shot('stopped-draft')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.at[1]).toBeLessThan(400)
      expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
      expect(t.onError).not.toHaveBeenCalled()
    })

    it('ends the turn in a narrow pane, whose footer wraps in columns', async () => {
      const t = stopping(shot('working', '45x24'), [shot('again', '45x24'), shot('stopped', '45x24')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Made from the captures: a dialog's rows, as the conversation can show them, over a box at rest.
    describe.each([['with its gutter', (row: string) => row], ['without', (row: string) => row.replace('┃', ' ')]])('a dialog\'s rows in the conversation, %s', (_how, drawn) => {
      // Whole rows, without the side column.
      const plain = (name: string) => shot(name, '160x40').split('\n').map((row) => stripVTControlCharacters(row).slice(0, 116).trimEnd())
      const quoted = (name: string, screen: string) => {
        const from = plain(name), start = from.findLastIndex((row) => /^ +▣/.test(row)) + 1
        return `${from.slice(start).filter(Boolean).map(drawn).join('\n')}\n\n${shot(screen)}`
      }
      it.each(['permission', 'question'])('presses nothing at rest under its %s', async (name) => {
        for (const open of [false, true]) {
          const t = stopping(quoted(name, 'stopped-draft'))
          t.controller.setTurnOpen('s1', open)
          expect(await t.stop()).toBe(!open)
          expect(t.keys).toEqual([])
        }
      })

      it.each(['permission', 'question'])('sees the turn end under its %s', async (name) => {
        const t = stopping(quoted(name, 'working-draft'), [quoted(name, 'again-draft'), quoted(name, 'stopped-draft')])
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape', 'Escape'])
        expect(t.onError).not.toHaveBeenCalled()
      })
    })

    it('sees the turn end in a wide pane, its side column beside the box', async () => {
      const t = stopping(shot('working', '160x40'), [shot('again-draft'), shot('stopped', '160x40')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    it('waits out a frame with nothing drawn, and presses the second its footer asks for then', async () => {
      const t = stopping(shot('working'), [['', shot('again-draft')], shot('stopped-draft')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // As measured: that one Esc closes it and ends the turn, which the engine's record never says.
    it.each(engine === 'opencode' ? ['permission', 'question'] : ['question'])('presses one Esc at its %s, and none at the box after it', async (name) => {
      for (const [size, after] of [['80x24', shot('stopped-draft')], ['160x40', shot('stopped', '160x40')]] as const) {
        const t = stopping(shot(name, size), [after])
        t.controller.setTurnOpen('s1', true)
        expect(await t.stop()).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        expect(t.ended).toHaveBeenCalledExactlyOnceWith({ read: true })
        expect(t.onError).not.toHaveBeenCalled()
      }
    })

    it.each(engine === 'opencode' ? ['permission', 'question'] : ['question'])('presses the second at a %s that came after the first', async (name) => {
      const t = stopping(shot('working'), [shot(name), shot('stopped-draft')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Esc there only opens another, and a second one goes back; Ctrl-C ends the turn, and at a prompt it could do more.
    it.runIf(engine === 'kilo').each(['permission', 'permission-esc'])('presses one Ctrl-C at its %s, and never a second', async (name) => {
      const t = stopping(shot(name), [shot('stopped-draft')])
      t.controller.setTurnOpen('s1', true)
      const second = t.controller.cancel('s1')
      expect(await t.stop()).toBe(true)
      await second
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError).not.toHaveBeenCalled()
      const u = stopping(shot(name))
      u.controller.setTurnOpen('s1', true)
      expect(await u.stop()).toBe(false)
      expect(u.keys).toEqual(['C-c'])
      expect(u.onError).toHaveBeenCalledExactlyOnceWith('s1', "Kilo didn't stop. Stop it in its terminal.")
    })

    it.runIf(engine === 'kilo')('presses no second at a permission that came after the first, and says it didn\'t stop', async () => {
      const t = stopping(shot('working'), [shot('permission')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(false)
      expect(t.keys).toEqual(['Escape'])
      expect(t.ended).not.toHaveBeenCalled()
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', `${called} didn't stop. Stop it in its terminal.`)
    })

    // The person pressed the first.
    it('presses one where its footer asks for the second already', async () => {
      const t = stopping(shot('again-draft'), [shot('stopped-draft')])
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    it('presses three at most, then says it didn\'t stop', async () => {
      const t = stopping(shot('working'), [shot('again-draft'), shot('working'), shot('again-draft')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop(10_000)).toBe(false)
      expect(t.keys).toEqual(['Escape', 'Escape', 'Escape'])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', `${called} didn't stop. Stop it in its terminal.`)
      expect(t.ended).not.toHaveBeenCalled()
    })

    it('presses no second where the turn ended meanwhile', async () => {
      const t = stopping(shot('working'), [shot('stopped-draft')])
      t.controller.setTurnOpen('s1', true)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    it.each([['idle', 'stopped-draft', {}], ['new, with no conversation yet', 'first', { sessionId: '' }]] as const)('presses nothing on one %s', async (_what, name, row) => {
      const t = stopping(shot(name), [], row)
      expect(await t.stop()).toBe(true)
      expect(t.keys).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
    })
  })

  // No key but Ctrl-C is known for these, and a second at an idle one can quit it (#6216).
  describe('a Stop on an engine with no policy', () => {
    const stopping = (engine: string, over: Partial<SessionInputDeps> = {}, row: Partial<RegisteredSession> = {}) => {
      const keys: string[] = [], onError = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => ({ ...session(engine as never), ...row }), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); return true }, capture: async () => null, onError, ...over })
      return { controller, keys, onError }
    }

    /** The core's answer once it closed the turn: the engine's own record told the end, or not. */
    const told = async () => true, untold = async () => false

    it.each(['cursor', 'copilot', 'devin', 'hermes', 'muse'])('%s: one Ctrl-C a turn, and none with no turn open, which is no failure', async (engine) => {
      const t = stopping(engine)
      expect(await t.controller.cancel('s1', told)).toBe(true)
      expect(t.keys).toEqual([])
      t.controller.setTurnOpen('s1', true)
      expect(await t.controller.cancel('s1', told)).toBe(true)
      expect(await t.controller.cancel('s1', told)).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // Its Ctrl-C may have done something else, as empty the box, with the turn running on.
    it('presses no second key after one whose end no record told, and says it didn\'t stop', async () => {
      const t = stopping('hermes')
      t.controller.setTurnOpen('s1', true)
      expect(await t.controller.cancel('s1', untold)).toBe(true)
      expect(await t.controller.cancel('s1', untold)).toBe(false)
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Hermes didn't stop. Stop it in its terminal.")
    })

    it.each([
      ['a turn since', (t: SessionInputController) => { t.onTurnStarted('s1', 'go on'); t.onTurnEnded('s1') }],
      ['its end told late', (t: SessionInputController) => { t.onTurnEnded('s1') }],
      ['the person\'s typing', (t: SessionInputController) => { t.personTyped('h1') }],
    ])('takes it for idle again after %s', async (_what, since) => {
      const t = stopping('hermes')
      t.controller.setTurnOpen('s1', true)
      await t.controller.cancel('s1', untold)
      since(t.controller)
      expect(await t.controller.cancel('s1', untold)).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // The core still reads the turn as open until the first is done closing it.
    it('presses nothing for a second Stop while the first one\'s end is being told', async () => {
      const t = stopping('hermes', { recordOpen: () => true })
      let done!: (ended: boolean) => void
      const first = t.controller.cancel('s1', () => new Promise<boolean>((resolve) => { done = resolve }))
      await vi.waitFor(() => expect(done).toBeDefined())
      expect(await t.controller.cancel('s1', told)).toBe(true)
      done(true)
      expect(await first).toBe(true)
      expect(t.keys).toEqual(['C-c'])
    })

    // Running when Harness came to it, no start of it is told: its record alone holds it open.
    it('presses for a turn that only its record holds open', async () => {
      const t = stopping('devin', { recordOpen: (id) => id === 's1' })
      expect(await t.controller.cancel('s1', told)).toBe(true)
      expect(t.keys).toEqual(['C-c'])
    })

    it('presses for a turn its record told only once it was read again', async () => {
      const t = stopping('hermes', { drain: async () => { t.controller.onTurnStarted('s1', 'typed by hand') } })
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      t.controller.forget('s1')
    })

    it('says it did not reach, and ends nothing, when its key was refused', async () => {
      const t = stopping('hermes', { sendKey: async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED) }), over = vi.fn(async () => {})
      t.controller.setTurnOpen('s1', true)
      expect(await t.controller.cancel('s1', over)).toBe(false)
      expect(over).not.toHaveBeenCalled()
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', 'Stop did not reach this agent.')
    })

    // Their turns are told late, or not at all: with none known, one may run.
    it.each(['pi', 'omp', 'amp', 'grok', 'commandcode', 'openclaw', 'terminal'])('%s: Ctrl-C at every Stop, as before', async (engine) => {
      const t = stopping(engine)
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['C-c', 'C-c'])
    })

    it('presses for an agent whose conversation is not known yet: no turn of it can be', async () => {
      const t = stopping('hermes', {}, { sessionId: '' })
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['C-c'])
    })
  })

  // The app's Stop on a real Codex 0.175.0 and 0.180.0, by their screens through Harness (#6069): Ctrl-C quits a Codex that is
  // idle, so a Stop that lands as its turn ends lost the agent; Esc ends the turn, and presses nothing on an idle one.
  describe.each(['0.175.0', '0.180.0'])("Codex %s's Stop (#6069)", (version) => {
    const screen = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "engines", "codex", "__fixtures__", `stop-${name}-${version}-80x24.txt`), "utf8")
    // Each key moves the pane on to its next screen, as Codex redraws after it.
    const stopping = (screens: Array<string | null>) => {
      const keys: string[] = [], onError = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, inject: async () => true,
        // As the terminal does: a key whose [allowed] says no is not pressed.
        sendKey: async (_id, key, allowed) => { if (allowed && !allowed()) return false; keys.push(key); return true },
        capture: async () => screens[Math.min(keys.length, screens.length - 1)], onError })
      return { controller, keys, onError }
    }

    it.each(['working-command', 'working-answer', 'approval', 'question'])('presses Esc once, never Ctrl-C, on %s', async (name) => {
      const t = stopping([screen(name), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    // Codex may take the key and end before its screen is read again (#6135): its Stop is the person's then, and its end
    // after it no stop of its own. One whose turn goes on after the key is not stopped, whatever it does later.
    it('takes a Codex that ends right after its key, before its screen says so, as stopped by the person', async () => {
      const keys: string[] = [], onError = vi.fn()
      let alive = true
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, terminalGone: async () => !alive, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); alive = false; return true },
        capture: async () => alive ? screen('working-command') : null, onError })
      expect(await controller.cancelConfirmed('s1')).toBe(true)
      expect(keys).toEqual(['Escape'])
      expect(onError).not.toHaveBeenCalled()
    })

    // A probe of the terminal that can't answer, as on a busy computer, says nothing of the engine: its Stop is not known
    // to have stopped anything, and nothing settles. Nor does a terminal known gone only once the Stop's hold is over.
    it.each([
      ['still running', async () => false],
      ['its terminal not known gone, the probe never answering', () => new Promise<boolean>(() => {})],
      ['its terminal known gone only after the Stop\'s hold', () => new Promise<boolean>((done) => setTimeout(() => done(true), 6_000))],
    ])('takes a Codex whose screen can\'t be read after its key, %s, as not known to have stopped', async (_why, terminalGone) => {
      vi.useFakeTimers()
      try {
        const keys: string[] = [], onError = vi.fn()
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          // Its probe as on a busy computer once the key is in: not alive, which is not gone.
          getSession: () => session('codex'), validateRuntime: async () => keys.length === 0, terminalGone, inject: async () => true,
          sendKey: async (_id, key) => { keys.push(key); return true },
          capture: async () => keys.length === 0 ? screen('working-command') : null, onError })
        const stopped = controller.cancel('s1')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(await stopped).toBe(false)
        expect(keys).toEqual(['Escape'])
        expect(onError).toHaveBeenCalledWith('s1', inlineSubmission.stop('codex')!.notStoppedText)
      } finally { vi.useRealTimers() }
    })

    it('tells the person a Codex whose screen can\'t be read after its key, still running, didn\'t stop', async () => {
      const keys: string[] = [], onError = vi.fn()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, terminalGone: async () => false, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); return true },
        capture: async () => keys.length === 0 ? screen('working-command') : null, onError })
      expect(await controller.cancel('s1')).toBe(false)
      expect(keys).toEqual(['Escape'])
      expect(onError).toHaveBeenCalledWith('s1', inlineSubmission.stop('codex')!.notStoppedText)
    })

    it('takes a Codex whose turn goes on after its key as not stopped, though it ends later', async () => {
      vi.useFakeTimers()
      try {
        const keys: string[] = [], onError = vi.fn()
        let alive = true
        const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: () => session('codex'), validateRuntime: async () => alive, inject: async () => true,
          sendKey: async (_id, key) => { keys.push(key); return true }, capture: async () => screen('working-command'), onError })
        const stopped = controller.cancel('s1')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(await stopped).toBe(false)
        alive = false
        expect(keys).toEqual(['Escape', 'Escape'])
        expect(onError).toHaveBeenCalledWith('s1', inlineSubmission.stop('codex')!.notStoppedText)
      } finally { vi.useRealTimers() }
    })

    it.each(['idle', 'interrupted-command-left'])('presses nothing on %s: its turn is over, and Ctrl-C would quit Codex', async (name) => {
      const t = stopping([screen(name)])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
    })

    it('closes a list open in the box with its first Esc, the words in it kept, then ends the turn with one more', async () => {
      const t = stopping([screen('list-open-working'), screen('list-closed-working'), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape', 'Escape'])
    })

    // Ctrl-C there only clears the person's words and the turn goes on (Tester02, 22 of 22 on 0.180.0); Esc ends it, the
    // words kept in the box, where nothing types them.
    it('presses Esc once with the person\'s words in the box, which stay there', async () => {
      const t = stopping([screen('words-in-box-working'), screen('words-in-box-interrupted')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    // Esc sends a message waiting under the working line at once, as a new turn; Ctrl-C ends the turn and puts it back.
    it('presses Ctrl-C, not Esc, while a message waits under the working line', async () => {
      const t = stopping([screen('message-waiting'), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['C-c'])
    })

    // Ctrl-C there only clears the person's words, and the turn goes on; Esc would send the waiting message.
    it('presses nothing with a message waiting and words in the box, and says how to stop it', async () => {
      const t = stopping([screen('message-waiting-words-in-box')])
      t.controller.cancel('s1')
      await vi.waitFor(() => expect(t.onError).toHaveBeenCalledWith('s1',
        "Codex didn't stop: its prompt has unsent text. Clear it in Codex's terminal, then press Stop again."))
      expect(t.keys).toEqual([])
    })

    // Where no key is known to be right, none is pressed, and the person is told the Stop did not reach the agent.
    it.each([
      ['the pane cannot be captured', { capture: async () => { throw new Error('no pane') } }],
      ['its reader fails', { readScreen: async () => { throw new Error('reader gone') } }],
    ] as const)('presses nothing when %s', async (_why, over) => {
      const onError = vi.fn(), keys: string[] = []
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); return true }, capture: async () => screen('working-command'), onError, ...over })
      controller.cancel('s1')
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.'))
      expect(keys).toEqual([])
    })

    it.each([
      ['is not pressed', false],
      ['may not have gone in', { state: 'unknown', dispatch: 'possibly_executed', reason: 'lost' } as const],
    ])('ends nothing when the key that closes a list over the box %s', async (_why, answer) => {
      const onError = vi.fn(), keys: string[] = []
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); return answer }, capture: async () => screen('list-open-working'), onError })
      controller.cancel('s1')
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.'))
      expect(keys).toEqual(['Escape'])
    })

    it('ends nothing when the list over the box stays after its key, read again five times', async () => {
      const t = stopping([screen('list-open-working')])
      t.controller.cancel('s1')
      await vi.waitFor(() => expect(t.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.'))
      expect(t.keys).toEqual(['Escape'])
    })

    it('presses nothing for a second Stop while the first finds no key', async () => {
      const t = stopping([null])
      const both = Promise.allSettled([t.controller.cancelConfirmed('s1'), t.controller.cancelConfirmed('s1')])
      // The second ends as the first did.
      expect((await both).map((each) => each.status === 'fulfilled' ? each.value : 'unsure')).toEqual(['unsure', 'unsure'])
      expect(t.keys).toEqual([])
    })

    it('presses Esc once for a Stop pressed twice', async () => {
      const t = stopping([screen('working-command'), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
    })

    // The screens a Stop reads one after another, the last kept; what the app types of the engine's own commands.
    const reads = (screens: string[], over: Partial<SessionInputDeps> = {}) => {
      const keys: string[] = [], commands: string[] = [], onError = vi.fn()
      let read = 0
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true, inject: async () => true,
        sendKey: async (_id, key) => { keys.push(key); return true },
        injectCommand: async (_id, line) => { commands.push(line); return true },
        capture: async () => screens[Math.min(read++, screens.length - 1)], onError, ...over })
      return { controller, keys, commands, onError }
    }
    const withCount = (name: string, count: number) => screen(name).replace(/1 background terminal running/g, `${count} background terminals running`)
    const left = {
      others: 'Codex stopped, but its command still runs. Send /stop to end it and everything else it runs in the background.',
      unsent: 'Codex stopped, but its command still runs and its prompt has unsent text. Clear that in its terminal, then send /stop.',
      both: 'Codex stopped, but its command still runs and its prompt has unsent text. Clear that in its terminal, then send /stop. It ends everything Codex runs in the background.',
    }

    // Esc ends the turn and leaves its command running; /stop in the empty box ends it, an earlier turn's as well.
    it('sends /stop once its Esc left only the command its turn waited on, the box empty and nothing asked', async () => {
      const t = reads([screen('working-command'), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.commands).toEqual(['/stop'])
      expect(t.onError).not.toHaveBeenCalled()
    })

    it('sends no /stop, and says what still runs, when a command from before the turn runs too', async () => {
      const t = reads([screen('working-command-earlier-left'), screen('interrupted-earlier-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.commands).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', left.others)
    })

    it('sends no /stop over the person\'s words in the box, and says to clear them first', async () => {
      const t = reads([screen('words-in-box-working'), screen('words-in-box-interrupted')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.commands).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', left.unsent)
    })

    it('says both with words in the box and a command from before the turn', async () => {
      const t = reads([withCount('words-in-box-working', 2), withCount('words-in-box-interrupted', 2)])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.commands).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', left.both)
    })

    it('reads the screen again right before /stop, and sends none once another command runs', async () => {
      const t = reads([screen('working-command'), screen('interrupted-command-left'), screen('interrupted-earlier-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.commands).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', left.others)
    })

    it('sends /stop once for a Stop pressed twice', async () => {
      const t = reads([screen('working-command'), screen('interrupted-command-left')])
      await Promise.all([t.controller.cancelConfirmed('s1'), t.controller.cancelConfirmed('s1')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      expect(t.commands).toEqual(['/stop'])
    })

    it('sends /stop on a narrow pane, its working line cut before the count', async () => {
      const narrow = screen('working-command').replace(/ · 1 background terminal running[^\n]*/, ' · 1 background termin…')
      const t = reads([narrow, screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.commands).toEqual(['/stop'])
    })

    it('says to clear the box first when /stop is refused for words typed into it meanwhile', async () => {
      const t = reads([screen('working-command'), screen('interrupted-command-left')], {
        injectCommand: async () => ({ state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }) })
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', left.unsent)
    })

    // A Stop that left nothing of its turn's running says nothing: a server from an earlier turn runs on as it did.
    it('says nothing of a command from before when its turn waited on none', async () => {
      const t = reads([screen('working-answer'), screen('interrupted-command-left')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.commands).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
    })

    // A message put back in the box is the person's: no /stop types behind it (#6057 says what waits there).
    it('sends no /stop after the Ctrl-C that put a waiting message back in the box', async () => {
      const t = reads([screen('message-waiting'), screen('words-in-box-interrupted')])
      expect(await t.controller.cancelConfirmed('s1')).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      expect(t.commands).toEqual([])
    })

    // #6057's line, said at the Stop only where the person's own message is known to be among what Ctrl-C put back: one
    // typed since the turn began, its Enter in and no turn of it recorded. A teammate's is put back for them, and said at
    // the person's next message.
    it.each([
      ['the person\'s', [undefined], 1], ['a teammate\'s', ['team:1'], 0],
      ['the person\'s, a teammate\'s after it', [undefined, 'team:1'], 1], ['a teammate\'s, the person\'s after it', ['team:1', undefined], 1],
    ] as const)('says the message waits in the box when %s waits under the Ctrl-C', async (_whose, from, told) => {
      const t = reading((_ms, keys) => keys.includes('C-c') ? screen('words-in-box-interrupted') : screen('message-waiting'),
        { beforeTeamWrite: async () => null, injectTeam: async (_id, text) => { t.typed.push(text); return true } })
      for (const [i, deliveryId] of from.entries()) {
        t.controller.submit('s1', `later ${i + 1}`, deliveryId)
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(t.typed).toEqual(from.map((_, i) => `later ${i + 1}`))
      expect(await settle(t.controller.cancel('s1'))).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError.mock.calls.filter(([, text]) => text === messageStillWaitsText('codex'))).toHaveLength(told)
      t.controller.forget('s1')
    })

    // Codex may draw its turn ended before the words Ctrl-C put back: the Stop reads on, within its own bound, until they
    // show, and says so once; nothing when they never show, or a turn or a message of the person's comes first (a real
    // Codex, batch D's e2e run, stopWithWaiting.e2e.ts:275).
    it.each([
      ['drawn a moment after its turn ended', 300, undefined, 1],
      ['never drawn', Infinity, undefined, 0],
      ['drawn after a new turn began', 300, 'turn', 0],
      ['drawn after the person sent another message', 300, 'message', 0],
    ] as const)('says the person\'s message waits in the box when its words are %s', async (_when, after, first, told) => {
      let pressedAt: number | null = null, turn = false
      const t = reading((ms, keys) => {
        if (!keys.includes('C-c')) return screen('message-waiting')
        pressedAt ??= ms
        // A turn of the person's own, the words in its box as it works.
        if (turn) return screen('words-in-box-working')
        return ms - pressedAt >= after ? screen('words-in-box-interrupted') : screen('idle')
      })
      t.controller.submit('s1', 'later 1')
      await vi.advanceTimersByTimeAsync(1_000)
      const stopped = t.controller.cancel('s1')
      await vi.waitUntil(() => pressedAt !== null)
      if (first === 'turn') turn = true
      if (first === 'message') t.controller.submit('s1', 'later 2')
      expect(await settle(stopped)).toBe(true)
      expect(t.keys).toEqual(['C-c'])
      expect(t.onError.mock.calls.filter(([, text]) => text === messageStillWaitsText('codex'))).toHaveLength(told)
      t.controller.forget('s1')
    })

    // Codex's own hook tells its turn ended once Ctrl-C goes in, often before the Stop's first read after the key: that end
    // forgets what was typed, so whose words were put back is taken before the key (a real Codex on a Mac, batch D).
    it.each([['at once', 0], ['a moment later', 300]] as const)(
      'says the person\'s message waits in the box when its turn\'s end is told before the first read and its words show %s', async (_when, after) => {
        let pressedAt: number | null = null
        const t = reading((ms, keys) => {
          if (!keys.includes('C-c')) return screen('message-waiting')
          pressedAt ??= ms
          return ms - pressedAt >= after ? screen('words-in-box-interrupted') : screen('idle')
        }, {
          sendKey: async (_id, key) => {
            t.keys.push(key)
            t.typed.push(key)
            if (key === 'C-c') t.controller.onTurnEnded('s1')
            return true
          },
        })
        t.controller.submit('s1', 'later 1')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(await settle(t.controller.cancel('s1'))).toBe(true)
        expect(t.keys).toEqual(['C-c'])
        expect(t.onError.mock.calls.filter(([, text]) => text === messageStillWaitsText('codex'))).toHaveLength(1)
        t.controller.forget('s1')
      })

    // Found in review: the watch outlasts the Stop, whose held and new messages go on 250 ms after it ends. A teammate's
    // typed while the box is read is not the person's: once Harness writes there, nothing more is read or said.
    it('says nothing of the box once a teammate\'s message is typed there as it is read, the person\'s words never shown', async () => {
      let reads = 0
      const t = reading(() => null, {
        beforeTeamWrite: async () => null,
        injectTeam: async (_id, text) => { t.typed.push(text); return true },
        // A pane read takes a moment, as tmux's does: the teammate's message comes and is typed during the fifth read after
        // the key, once the Stop's hold let go.
        capture: async () => {
          if (!t.keys.includes('C-c')) return screen('message-waiting')
          if (++reads === 5) {
            t.controller.submit('s1', 'from a teammate', 'team:1')
            await new Promise((done) => setTimeout(done, 50))
          }
          return t.typed.includes('from a teammate') ? screen('words-in-box-interrupted') : screen('idle')
        },
      })
      t.controller.submit('s1', 'later 1')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await settle(t.controller.cancel('s1'))).toBe(true)
      expect(t.typed).toContain('from a teammate')
      expect(t.onError.mock.calls.filter(([, text]) => text === messageStillWaitsText('codex'))).toHaveLength(0)
      t.controller.forget('s1')
    })

    afterEach(() => vi.useRealTimers())
    // A pane read as the app reads it now, on the test's clock: [shown] gives the screen for the time since the test began.
    // [shown] is given the keys pressed so far too, as Codex draws its turn ended once its Stop's key goes in.
    const reading = (shown: (ms: number, keys: readonly string[]) => string | null, over: Partial<SessionInputDeps> = {}) => {
      vi.useFakeTimers()
      const keys: string[] = [], typed: string[] = [], onError = vi.fn(), begun = Date.now()
      const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('codex'), validateRuntime: async () => true,
        inject: async (_id, text) => { typed.push(text); return true },
        sendKey: async (_id, key, allowed) => { if (allowed && !allowed()) return false; keys.push(key); typed.push(key); return true },
        capture: async () => shown(Date.now() - begun, keys), onError, ...over })
      const sent = async (text: string) => {
        controller.submit('s1', text)
        await vi.advanceTimersByTimeAsync(1)
        expect(controller.awaitingConfirmation('s1')).toBe(true)
      }
      return { controller, keys, typed, onError, sent }
    }
    const settle = async <T>(running: Promise<T>, ms = 5_000) => { await vi.advanceTimersByTimeAsync(ms); return running }

    it('presses nothing on a screen it cannot read, says the Stop did not reach the agent, and settles nothing', async () => {
      let readable = true
      const t = reading(() => readable ? screen('idle') : null)
      await t.sent('hello')
      readable = false
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(500)
      expect(t.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.')
      expect(t.keys).toEqual([])
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      const confirmed = t.controller.cancelConfirmed('s1').catch((error: Error) => error.name)
      expect(await settle(confirmed, 500)).toBe('StopUnsure')
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      t.controller.forget('s1')
    })

    // It pressed nothing and ended nothing, and ended all the same what the first had left as it was (#6050).
    it('settles nothing at a second Stop either, pressed while the first finds no key', async () => {
      let readable = true
      const t = reading(() => readable ? screen('idle') : null)
      await t.sent('hello')
      readable = false
      const both = Promise.allSettled([t.controller.cancelConfirmed('s1'), t.controller.cancelConfirmed('s1')])
      expect((await settle(both)).map((each) => each.status === 'fulfilled' ? each.value : 'unsure')).toEqual(['unsure', 'unsure'])
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      t.controller.forget('s1')
    })

    // Its Esc closed the list and no more: with a message waiting and words in the box, no key ends the turn.
    it('moves nothing kept when it closed a list and then was not sure, and a later Stop still finds it all', async () => {
      const told: Array<readonly string[]> = [], left = { ...nothingLeft(), back: (_session: RegisteredSession, texts: readonly string[]) => { told.push(texts) } }
      let shown = screen('working-command')
      // Its Ctrl-C ends the turn and puts the waiting message back in the box (#6069).
      const t = reading((_ms, keys) => keys.includes('C-c') ? screen('words-in-box-interrupted') : shown,
        { left, beforeTeamWrite: async () => null, injectTeam: async () => true })
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', 'later 1', 'team:1')
      await vi.advanceTimersByTimeAsync(1_000)
      shown = screen('list-open-working')
      const stopped = t.controller.cancelConfirmed('s1').catch((error: Error & { told?: string }) => error.told)
      // The Esc is pressed; what it hid is drawn then.
      await vi.advanceTimersByTimeAsync(50)
      shown = screen('message-waiting-words-in-box')
      expect(await settle(stopped)).toMatch(/^Codex didn't stop: /)
      expect([t.keys, told]).toEqual([['Escape'], []])
      expect(t.controller.awaitingConfirmation('s1')).toBe(false)
      t.controller.submit('s1', 'go on')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['Escape', 'go on'])
      shown = screen('message-waiting')
      expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
      expect([t.keys, told]).toEqual([['Escape', 'C-c'], [['later 1']]])
      t.controller.forget('s1')
    })

    // Just sent, Codex has not drawn its turn yet: idle then means not started, not over.
    it('reads again a moment when a message awaits its turn, and presses Esc once the turn shows', async () => {
      const t = reading((ms, keys) => keys.length ? screen('idle') : ms < 600 ? screen('idle') : screen('working-command'))
      await t.sent('hello')
      expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      t.controller.forget('s1')
    })

    it('reads again while a message is still being typed, its Enter not yet back', async () => {
      let typing!: () => void
      const t = reading((ms, keys) => keys.length ? screen('idle') : ms < 600 ? screen('idle') : screen('working-command'), {
        inject: () => new Promise<boolean>((resolve) => { typing = () => resolve(true) }) })
      t.controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(1)
      const stopped = t.controller.cancelConfirmed('s1')
      await vi.advanceTimersByTimeAsync(300)
      typing()
      expect(await settle(stopped)).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      t.controller.forget('s1')
    })

    // As a look at a box finds its words there at last, and presses it.
    it('reads again while a late Enter goes in, and once it went in', async () => {
      let entered!: () => void, looks = 0
      const enter = new Promise<void>((resolve) => { entered = resolve })
      // Codex draws its turn ended once the Esc goes in.
      const t = reading((ms, keys) => keys.length || ms < 1_900 ? screen('idle') : screen('working-command'), {
        inject: async () => terminalEnterWithheld('screen_unreadable'),
        left: { ...nothingLeft(), has: () => looks === 0, look: async () => { looks++; await enter; return { end: 'sent', result: { state: 'succeeded', dispatch: 'executed' } as never } } } })
      t.controller.submit('s1', 'hello')
      await vi.advanceTimersByTimeAsync(1_010)
      const stopped = t.controller.cancelConfirmed('s1')
      await vi.advanceTimersByTimeAsync(300)
      entered()
      expect(await settle(stopped)).toBe(true)
      expect(t.keys).toEqual(['Escape'])
      t.controller.forget('s1')
    })

    // It is never sent, so no turn of it can come. Waited for, the Stop stood still until its time was up, and the write with it,
    // which asks the box what became of its words only once the Stop's key is in (#6050).
    it.each<[string, TerminalActionResult | null, string[]]>([
      ['in its checks', null, []], ['not pasted yet', terminalActionNotStarted(STOPPED_FIRST), ['queued', 'rejected']],
      ['pasted, its Enter held back', terminalEnterWithheld('stopped'), ['queued', 'unknown']],
    ])('waits for no turn of a message %s as it came: nothing goes on, said at once', async (_where, answer, said) => {
      let asked = false, written!: () => void, answered: boolean | null = null
      const typed = new Promise<TerminalActionResult>((resolve) => { written = () => resolve(answer!) }), events: string[] = []
      const t = reading(() => screen('idle'), { beforeTeamWrite: () => answer ? Promise.resolve(null) : new Promise(() => {}),
        injectTeam: () => { asked = true; return typed }, left: { ...nothingLeft(), has: () => asked, stopped: () => asked },
        onDelivery: ({ state }) => { events.push(state) } })
      t.controller.submit('s1', 'hello', 'team:1')
      await vi.advanceTimersByTimeAsync(1)
      void t.controller.cancelConfirmed('s1').then((ok) => { answered = ok })
      await vi.advanceTimersByTimeAsync(50)
      written()
      await vi.advanceTimersByTimeAsync(200)
      expect(answered).toBe(true)
      expect(t.keys).toEqual([])
      await vi.advanceTimersByTimeAsync(500)
      if (answer) expect(events).toEqual(said)
      t.controller.forget('s1')
    })

    it('presses nothing when no turn shows within its start time, and reads no more with none awaited', async () => {
      const t = reading(() => screen('idle'))
      await t.sent('hello')
      let answered = false
      const stopped = t.controller.cancelConfirmed('s1').then((ok) => { answered = true; return ok })
      await vi.advanceTimersByTimeAsync(1_400)
      expect(answered).toBe(false)
      expect(await settle(stopped)).toBe(true)
      expect(t.keys).toEqual([])
      const idle = reading(() => screen('idle'))
      let idleAnswered = false
      void idle.controller.cancelConfirmed('s1').then(() => { idleAnswered = true })
      await vi.advanceTimersByTimeAsync(1)
      expect(idleAnswered).toBe(true)
      expect(idle.keys).toEqual([])
      t.controller.forget('s1')
    })

    // A long draft can push the working line out of the screen read: a turn open by this record is not let run unsaid.
    it('says the Stop did not reach the agent when its turn is open by this record and the screen shows none', async () => {
      const t = reading(() => screen('idle'))
      t.controller.setTurnOpen('s1', true)
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(t.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.')
      expect(t.keys).toEqual([])
      t.controller.forget('s1')
    })

    it('presses its key once for two Stops at once', async () => {
      const t = reading((ms) => ms < 1 ? screen('message-waiting') : screen('interrupted-command-left'))
      const both = Promise.all([t.controller.cancelConfirmed('s1'), t.controller.cancelConfirmed('s1')])
      expect(await settle(both)).toEqual([true, true])
      expect(t.keys).toEqual(['C-c'])
      t.controller.forget('s1')
    })

    it('presses nothing on a screen read too slowly, before held messages could be typed under the key', async () => {
      const t = reading(() => screen('working-command'), { capture: async () => {
        await new Promise((resolve) => setTimeout(resolve, 3_100))
        return screen('working-command')
      } })
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(4_000)
      expect(t.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.')
      expect(t.keys).toEqual([])
      t.controller.forget('s1')
    })

    it('says Codex didn\'t stop, and settles nothing, while the screen still shows its turn after the key', async () => {
      const t = reading(() => screen('working-command'))
      await t.sent('hello')
      t.controller.setTurnOpen('s1', true)
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(4_000)
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Codex didn't stop. Press Esc in its terminal.")
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      t.controller.forget('s1')
    })

    // Builder12, on part 1: a message whose turn shows only after the Stop's start time would run, the Stop said and done.
    describe('a turn that shows after its Stop pressed nothing', () => {
      // The app's late Stop goes as the person's does (core/turns/cancel.ts).
      const late = (shown: (ms: number, keys: readonly string[]) => string | null, over: Partial<SessionInputDeps> = {}) => {
        const restop = vi.fn()
        const t = reading(shown, { restop, ...over })
        restop.mockImplementation((id: string, source: StopSource) => { void t.controller.cancel(id, undefined, source) })
        return { ...t, restop }
      }
      const stoppedEarly = async (t: ReturnType<typeof late>) => {
        await t.sent('hello')
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        expect(t.keys).toEqual([])
      }
      let turn: 'none' | 'shown' | 'words' = 'none'
      const codex = (_ms: number, keys: readonly string[]) => keys.length ? screen('interrupted-command-left')
        : turn === 'shown' ? screen('working-command') : turn === 'words' ? screen('words-in-box-working') : screen('idle')
      beforeEach(() => { turn = 'none' })

      it('is stopped with Esc when it is that very message\'s turn, within the late time, and only once', async () => {
        const t = late(codex)
        await stoppedEarly(t)
        await vi.advanceTimersByTimeAsync(20_000)
        turn = 'shown'
        t.controller.onTurnStarted('s1', 'hello')
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).toHaveBeenCalledExactlyOnceWith('s1', 'device')
        expect(t.keys).toEqual(['Escape'])
        t.controller.forget('s1')
      })

      // A late Stop is its first Stop's again: a program's stays a program's, and never lets a message take a prompt's place (#6252).
      it('is stopped as the Stop it follows: a program\'s stays a program\'s', async () => {
        const t = late(codex)
        await t.sent('hello')
        await settle(t.controller.cancel('s1', undefined, 'program'))
        expect(t.keys).toEqual([])
        turn = 'shown'
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).toHaveBeenCalledExactlyOnceWith('s1', 'program')
        t.controller.forget('s1')
      })

      it.each([
        ['its words', '[Image #][Image #]hi', 'hi', '[Image #1][Image #2]\nhi'],
        // A command's pictures go after its words, which an engine reads as a command only at the start of its box.
        ['a command', '/review this[Image #][Image #]', '/review this', '/review this [Image #1] [Image #2]'],
      ])('is stopped when it is that very message\'s turn, recorded with its pictures\' numbers after %s (#6162)', async (_after, content, words, prompt) => {
        const t = late(codex)
        t.controller.submit('s1', content, undefined, undefined, undefined, { files: ['/kept/picture-a.png', '/kept/picture-b.jpg'], words })
        await vi.advanceTimersByTimeAsync(1)
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        expect(t.keys).toEqual([])
        turn = 'shown'
        t.controller.onTurnStarted('s1', prompt)
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).toHaveBeenCalledExactlyOnceWith('s1', 'device')
        t.controller.forget('s1')
      })

      it('is let run after the late time, or when it is a turn of other words', async () => {
        const t = late(codex)
        await stoppedEarly(t)
        turn = 'shown'
        t.controller.onTurnStarted('s1', 'something else')
        t.controller.onTurnStarted('s1', 'hello')
        turn = 'none'
        const u = late(codex)
        await stoppedEarly(u)
        await vi.advanceTimersByTimeAsync(31_000)
        turn = 'shown'
        u.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        expect(u.restop).not.toHaveBeenCalled()
        t.controller.forget('s1'); u.controller.forget('s1')
      })

      // A new conversation of Claude Code's tells its first turn's start a second late, and no end of one stopped by then (#6216).
      it('is told ended, with no key, when its Stop ended it before its start was recorded', async () => {
        const t = late((_ms, keys) => keys.length ? screen('interrupted-command-left') : screen('working-command'))
        await t.sent('hello')
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        expect(t.keys).toEqual(['Escape'])
        t.controller.onTurnStarted('s1', 'hello')
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).toHaveBeenCalledExactlyOnceWith('s1', 'device', true)
        t.controller.forget('s1')
      })

      // Claude Code records a paste inside an envelope of its own.
      it('is told ended when its start is recorded as a paste, once its screen can be read', async () => {
        let unread = 2, again = false
        const t = late((_ms, keys) => !keys.length ? screen('working-command') : again && unread-- > 0 ? null : screen('interrupted-command-left'), {
          submission: { ...inlineSubmission, policy: () => submissionPolicy('claude'), echo: async (_session, recorded) => ({ start: recorded.indexOf('hello'), end: recorded.indexOf('hello') + 5 }) } })
        await t.sent('hello')
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        again = true
        t.controller.onTurnStarted('s1', '<pasted_content id="04e3">\nhello\n</pasted_content id="04e3">')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).toHaveBeenCalledExactlyOnceWith('s1', 'device', true)
        t.controller.forget('s1')
      })

      // Typed in the terminal, its words are not known: the engine puts them back in its box, and there they stay.
      it('is told ended when it was typed in the terminal, only with those very words back in the box', async () => {
        for (const [after, box, told] of [['words-in-box-interrupted', 'own', 1], ['words-in-box-interrupted', 'other', 0], ['words-in-box-interrupted', 'maybe', 0], ['interrupted-command-left', 'empty', 0]] as const) {
          const read = vi.fn(async () => ({ draft: box !== 'empty', composer: true, nativeDraft: 'pending' as const, box }))
          const t = late((_ms, keys) => keys.length ? screen(after) : screen('working-command'), { submission: { ...inlineSubmission, read } })
          expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
          expect(t.keys).toEqual(['Escape'])
          t.controller.onTurnStarted('s1', 'typed by hand')
          await vi.advanceTimersByTimeAsync(4_000)
          expect(t.restop, box).toHaveBeenCalledTimes(told)
          if (told) expect(read).toHaveBeenLastCalledWith(expect.anything(), screen(after), 'typed by hand')
          t.controller.forget('s1')
        }
      })

      it('is not told ended again where its own end comes with its start', async () => {
        const t = late((_ms, keys) => keys.length ? screen('interrupted-command-left') : screen('working-command'))
        await t.sent('hello')
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        t.controller.onTurnStarted('s1', 'hello')
        t.controller.onTurnEnded('s1', false, true)
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })

      it('is not told ended while its screen can\'t be read', async () => {
        let again = false
        const t = late((_ms, keys) => again ? null : keys.length ? screen('interrupted-command-left') : screen('working-command'))
        await t.sent('hello')
        expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
        again = true
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })

      it('is left as it is after a Stop that ended it, when it runs, is of other words, or was open as the Stop came', async () => {
        for (const [open, words, runs] of [[false, 'hello', true], [false, 'something else', false], [true, 'hello', false]] as const) {
          let again = false
          const t = late((_ms, keys) => keys.length && !again ? screen('interrupted-command-left') : screen('working-command'))
          if (open) t.controller.onTurnStarted('s1', 'before it')
          await t.sent('hello')
          expect(await settle(t.controller.cancelConfirmed('s1'))).toBe(true)
          again = runs
          t.controller.onTurnStarted('s1', words)
          await vi.advanceTimersByTimeAsync(4_000)
          expect(t.restop).not.toHaveBeenCalled()
          t.controller.forget('s1')
        }
      })

      it('is let run once the person sends anything after the Stop, even while it reads', async () => {
        const t = late(codex)
        await stoppedEarly(t)
        t.controller.submit('s1', 'go on')
        await vi.advanceTimersByTimeAsync(1)
        turn = 'shown'
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        // Sent while the Stop still read the screen for the turn: held, typed after it, and the person's.
        turn = 'none'
        const u = late(codex)
        await u.sent('hello')
        const stopped = u.controller.cancelConfirmed('s1')
        await vi.advanceTimersByTimeAsync(300)
        u.controller.submit('s1', 'go on')
        expect(await settle(stopped)).toBe(true)
        turn = 'shown'
        u.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(u.restop).not.toHaveBeenCalled()
        t.controller.forget('s1'); u.controller.forget('s1')
      })

      // Their message left in the box and sent with their own Enter in the terminal is a turn of the same words, and theirs.
      it('is let run once the person types into the terminal after the Stop', async () => {
        const t = late(codex)
        await stoppedEarly(t)
        t.controller.personTyped('h1')
        turn = 'shown'
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        expect(t.keys).toEqual([])
        t.controller.forget('s1')
      })

      it('presses nothing, touches nothing and says nothing once the person\'s words are in the box', async () => {
        const kept = { ...nothingLeft(), stop: vi.fn() }
        const t = late(codex, { left: kept })
        await stoppedEarly(t)
        turn = 'words'
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        // Words left in the box after the Stop: the message before it went in over none.
        let left = false
        const u = late(codex, { left: { ...kept, has: () => left } })
        turn = 'none'
        await stoppedEarly(u)
        left = true
        kept.stop.mockClear()
        turn = 'shown'
        u.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        for (const each of [t, u]) {
          expect(each.restop).not.toHaveBeenCalled()
          expect(each.keys).toEqual([])
          expect(each.onError).not.toHaveBeenCalled()
        }
        expect(kept.stop).not.toHaveBeenCalled()
        t.controller.forget('s1'); u.controller.forget('s1')
      })

      it('says nothing when the turn is over by the time it reads', async () => {
        const t = late(codex)
        await stoppedEarly(t)
        t.controller.onTurnStarted('s1', 'hello')
        await vi.advanceTimersByTimeAsync(4_000)
        expect(t.restop).not.toHaveBeenCalled()
        expect(t.onError).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })
    })

    it('ends a second Stop as the first: not stopped, told once', async () => {
      const t = reading(() => screen('working-command'))
      t.controller.setTurnOpen('s1', true)
      const first = t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(200)
      const second = t.controller.cancel('s1')
      expect(await settle(Promise.all([first, second]))).toEqual([false, false])
      expect(t.keys).toEqual(['Escape', 'Escape'])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Codex didn't stop. Press Esc in its terminal.")
      t.controller.forget('s1')
    })

    // The agent's check before its reads can take seconds: the hold runs from the Stop, not from its first read.
    it('types no /stop once the messages held behind its key go on, its agent check slow', async () => {
      const commands: string[] = []
      let pressed = false
      const t = reading((_ms, keys) => keys.length || pressed ? screen('interrupted-command-left') : screen('working-command'), {
        validateRuntime: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 3_000)),
        sendKey: async (_id, key) => { pressed = true; return key === 'Escape' },
        capture: async () => {
          await new Promise((resolve) => setTimeout(resolve, 600))
          return pressed ? screen('interrupted-command-left') : screen('working-command')
        },
        injectCommand: async (_id, line) => { commands.push(line); return true },
      })
      const stopped = t.controller.cancelConfirmed('s1')
      expect(await settle(stopped, 8_000)).toBe(true)
      expect(commands).toEqual([])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1',
        'Codex stopped, but its command still runs. Send /stop to end it and everything else it runs in the background.')
      t.controller.forget('s1')
    })

    it('arms no late Stop for a message the person sent while its agent check ran', async () => {
      const restop = vi.fn()
      let slow = false, shown = false
      const t = reading(() => shown ? screen('working-command') : screen('idle'), { restop,
        validateRuntime: () => slow ? new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 800)) : Promise.resolve(true) })
      await t.sent('hello')
      slow = true
      const stopped = t.controller.cancelConfirmed('s1')
      await vi.advanceTimersByTimeAsync(100)
      t.controller.submit('s1', 'go on')
      expect(await settle(stopped)).toBe(true)
      shown = true
      t.controller.onTurnStarted('s1', 'hello')
      await vi.advanceTimersByTimeAsync(4_000)
      expect(restop).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    it('tells the person of their Stop that a device\'s Stop, pressing as it came, did not stop Codex', async () => {
      const t = reading(() => screen('working-command'))
      t.controller.setTurnOpen('s1', true)
      const device = t.controller.cancelConfirmed('s1').catch(() => 'unsure')
      await vi.advanceTimersByTimeAsync(200)
      const person = t.controller.cancel('s1')
      expect(await settle(Promise.all([device, person]))).toEqual(['unsure', false])
      expect(t.onError).toHaveBeenCalledExactlyOnceWith('s1', "Codex didn't stop. Press Esc in its terminal.")
      t.controller.forget('s1')
    })

    // Behind the pane's lock its key can take seconds to go in: the screen it reads after is Codex's, not a held message's.
    it('reads its full time after a key slow to go in, and finds the turn ended', async () => {
      let pressed = false
      const t = reading(() => pressed ? screen('idle') : screen('working-command'), {
        sendKey: async () => { await new Promise((resolve) => setTimeout(resolve, 4_100)); pressed = true; return true } })
      t.controller.setTurnOpen('s1', true)
      const stopped = t.controller.cancel('s1')
      expect(await settle(stopped, 8_000)).toBe(true)
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    it('says nothing, and settles nothing, when its turn still shows after the held messages went on', async () => {
      const t = reading(() => screen('working-command'), {
        sendKey: async () => { await new Promise((resolve) => setTimeout(resolve, 4_100)); return true } })
      t.controller.setTurnOpen('s1', true)
      const stopped = t.controller.cancel('s1')
      expect(await settle(stopped, 8_000)).toBe(false)
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    it('presses nothing on a screen whose capture never answers, and a later Stop still goes', async () => {
      let hung = true
      const t = reading(() => null, { capture: () => hung ? new Promise<string>(() => {}) : Promise.resolve(screen('working-command')) })
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(4_000)
      expect(t.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.')
      hung = false
      void t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(10)
      expect(t.keys).toEqual(['Escape'])
      t.controller.forget('s1')
    })

    it('types a message sent while it reads the screen after its key, and keeps it', async () => {
      const t = reading((ms, keys) => keys.length ? screen('idle') : ms < 600 ? screen('idle') : screen('working-command'))
      await t.sent('first')
      const stopped = t.controller.cancelConfirmed('s1')
      await vi.advanceTimersByTimeAsync(100)
      t.controller.submit('s1', 'second')
      expect(await settle(stopped)).toBe(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['first', 'Escape', 'second'])
      t.controller.forget('s1')
    })
  })

  // Seen once in seven Codex Stop runs (2026-11-10), kept on Claude Code, whose Stop is still Ctrl-C whatever its screen shows
  // (Esc since, read from the screen first: #6069, #6216): a message sent within a second of Stop was typed while the
  // key was still on its way, then the cancel's bookkeeping, done after the key, settled it as cancelled and
  // dropped its submit check, so it was received and never typed into a turn.
  it.each(['cancel', 'cancelConfirmed'] as const)('types a message sent while %s is still pressing its key after it, and keeps it', async (how) => {
    vi.useFakeTimers()
    let pressed!: (ok: boolean) => void
    const keys: string[] = [], typed: string[] = [], said: string[] = []
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async (_id, text) => { typed.push(text); return true },
      sendKey: (_id, key) => { keys.push(key); return key === 'Escape' ? new Promise<boolean>(resolve => { pressed = resolve }) : Promise.resolve(true) },
      onError: vi.fn() }))
    controller.setTurnOpen('s1', true)
    const cancelled = how === 'cancel' ? (controller.cancel('s1'), Promise.resolve(true)) : controller.cancelConfirmed('s1')
    await vi.advanceTimersByTimeAsync(1)
    expect(keys).toEqual(['Escape'])
    controller.submit('s1', 'after stop', undefined, (outcome) => { said.push(outcome) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed).toEqual([])
    pressed(true)
    expect(await cancelled).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed).toEqual(['after stop'])
    expect(said).toEqual([])
    controller.onTurnStarted('s1', 'after stop')
    expect(said).toEqual(['started'])
    controller.forget('s1')
  })

  describe('while a cancel presses its key', () => {
    const pressing = (over: { validateRuntime?: () => Promise<boolean>; terminalGone?: () => Promise<boolean>; inject?: (text: string) => Promise<boolean>; key?: () => Promise<boolean> } = {}) => {
      let pressed!: (ok: boolean) => void
      const typed: string[] = [], said: Record<string, string[]> = {}, onError = vi.fn()
      const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: () => session('claude'), validateRuntime: over.validateRuntime ?? (async () => true), terminalGone: over.terminalGone,
        inject: async (_id, text) => { typed.push(text); return over.inject ? over.inject(text) : true },
        sendKey: (_id, key) => key === 'Escape' ? over.key?.() ?? new Promise<boolean>(resolve => { pressed = resolve }) : Promise.resolve(true),
        onError }))
      const send = (text: string) => controller.submit('s1', text, undefined, (outcome) => { (said[text] ??= []).push(outcome) })
      return { controller, typed, said, onError, send, press: (ok = true) => pressed(ok) }
    }

    it('holds a device\'s control, then gives it', async () => {
      vi.useFakeTimers()
      const t = pressing()
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.controller.acquireControl('s1', { forAnswer: true })).toBeNull()
      t.press()
      await vi.advanceTimersByTimeAsync(1)
      expect(t.controller.acquireControl('s1', { forAnswer: true })).not.toBeNull()
      t.controller.forget('s1')
    })

    it('types every message sent meanwhile, after the key and in order, without waiting for a turn', async () => {
      vi.useFakeTimers()
      const t = pressing()
      t.controller.setTurnOpen('s1', true)
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      for (const text of ['a', 'b', 'c']) t.send(text)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual([])
      t.press()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['a', 'b', 'c'])
      t.controller.forget('s1')
    })

    it('of an engine whose box is not read, holds a write already on its way whose turn to be typed comes meanwhile, and types it first', async () => {
      vi.useFakeTimers()
      let written!: (ok: boolean) => void
      const t = pressing({ inject: (text) => text === 'one' ? new Promise<boolean>(resolve => { written = resolve }) : Promise.resolve(true) })
      t.controller.setTurnOpen('s1', true)
      t.send('one'); t.send('two')
      await vi.advanceTimersByTimeAsync(1)
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      t.send('three')
      written(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['one'])
      t.press()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['one', 'two', 'three'])
      t.controller.forget('s1')
    })

    // A terminal that doesn't answer has no engine to see, and may have one: its turn is not told as over.
    it.each<[string, () => Promise<boolean>]>([
      ['says neither', async () => false],
      ['still doesn\'t answer', () => new Promise(() => {})],
    ])('a Stop of an agent whose terminal %s says that it did not reach it, and ends no turn', async (_, terminalGone) => {
      vi.useFakeTimers()
      const over = vi.fn()
      const t = pressing({ validateRuntime: async () => false, terminalGone })
      const app = t.controller.cancel('s1', over)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await app).toBe(false)
      expect(t.onError.mock.calls).toEqual([['s1', 'Stop did not reach this agent.']])
      const device = expect(t.controller.cancelConfirmed('s1', over)).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(2_000)
      await device
      expect(over).not.toHaveBeenCalled()
      const gone = pressing({ validateRuntime: async () => false, terminalGone: async () => true })
      expect(await gone.controller.cancel('s1', over)).toBe(true)
      expect(gone.onError).toHaveBeenCalledWith('s1', 'This agent process is no longer running.')
      expect(over).toHaveBeenCalledOnce()
    })

    it('reports gone processes and forgotten agents, and lets held messages continue after a failed key', async () => {
      vi.useFakeTimers()
      const gone = pressing({ validateRuntime: async () => { await new Promise(resolve => setTimeout(resolve, 100)); return false } })
      gone.controller.cancel('s1')
      gone.send('to nobody')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(gone.said).toEqual({ 'to nobody': ['runtime_gone'] })
      expect(gone.onError).toHaveBeenCalledWith('s1', 'This agent process is no longer running.')
      const forgotten = pressing()
      forgotten.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      forgotten.send('to a forgotten agent')
      forgotten.controller.forget('s1')
      forgotten.press()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(forgotten.typed).toEqual([])
      expect(forgotten.said).toEqual({ 'to a forgotten agent': ['agent_gone'] })
      const failed = pressing({ key: () => Promise.reject(new Error('the terminal is gone')) })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      failed.controller.cancel('s1')
      failed.send('after a failed stop')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(failed.onError).toHaveBeenCalledWith('s1', 'Stop did not reach this agent.')
      expect(failed.typed).toEqual(['after a failed stop'])
      warn.mockRestore()
    })

    it('holds a message for at most 5 s behind a key that does not go, and a held one can be cancelled', async () => {
      vi.useFakeTimers()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const t = pressing()
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      t.send('waiting')
      t.controller.submit('s1', 'withdrawn', 'delivery-withdrawn')
      expect(t.controller.cancelDelivery('delivery-withdrawn')).toBe(true)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(t.typed).toEqual([])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(t.typed).toEqual(['waiting'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cancel still pressing after 5000 ms'))
      t.press()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.typed).toEqual(['waiting'])
      warn.mockRestore()
      t.controller.forget('s1')
    })

    // Sent after the Stop and typed past its hold, as the key goes in at last: that key is not this message's end.
    it('a message whose write began after the Stop is not stopped by it, and awaits its turn', async () => {
      vi.useFakeTimers()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let written!: (ok: boolean) => void
      const t = pressing({ inject: () => new Promise<boolean>(resolve => { written = resolve }) })
      t.controller.cancel('s1')
      await vi.advanceTimersByTimeAsync(1)
      t.send('after stop')
      await vi.advanceTimersByTimeAsync(6_000)
      expect(t.typed).toEqual(['after stop'])
      t.press()
      await vi.advanceTimersByTimeAsync(1)
      written(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(t.said).toEqual({})
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      t.controller.onTurnStarted('s1', 'after stop')
      expect(t.said).toEqual({ 'after stop': ['started'] })
      warn.mockRestore()
      t.controller.forget('s1')
    })
  })

  // Told how it ended, a delivery awaited after that would be taken for the person's own, its Enter pressed again.
  it.each([['before', 'feature:1'], ['as', 'feature:1'], ['as', 'team:1']] as const)('a delivery a Stop settled %s it is written is awaited no more (%s)', async (when, id) => {
    vi.useFakeTimers()
    const wait = () => { let go!: () => void; const done = new Promise<void>(resolve => { go = resolve }); return { done, go } }
    const checked = wait(), key = wait(), written = wait()
    const onDelivery = vi.fn(), onError = vi.fn(), keys: string[] = [], checks = [checked.done]
    const write = async () => { await written.done; return true }
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => { await checks.shift(); return true },
      beforeTeamWrite: async () => null, injectTeam: write, inject: write,
      sendKey: async (_id, pressed) => { keys.push(pressed); if (pressed === 'Escape') await key.done; return true },
      capture: async () => claudeBox('a delivery', '✻ Brewed for 3s · done 8:41 AM\n\n'), onError, onDelivery }))
    controller.submit('s1', 'a delivery', id)
    if (when === 'as') checked.go()
    await vi.advanceTimersByTimeAsync(1)
    controller.cancel('s1')
    await vi.advanceTimersByTimeAsync(1)
    for (const step of [key, checked, written]) { step.go(); await vi.advanceTimersByTimeAsync(1) }
    expect(controller.awaitingConfirmation('s1')).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(keys).toEqual(['Escape'])
    expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'unknown'])
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  // Settled at the Stop as if it had been typed, its mailbox refused the write that had typed nothing yet, and it was lost,
  // its sender sent to look at a pane that held nothing (a real agy, a Stop 0.1 s after the send, #6050).
  describe('a teammate\'s message a Stop meets on its way', () => {
    type Step = 'process' | 'look' | 'write' | 'key'
    const refused = (reason: string): TerminalActionResult => ({ state: 'failed', dispatch: 'not_started', reason })
    /** Its checks (the process, the look at the pane), its writes and the Stop's key: one in [held] ends once [go] says so.
     *  [writes]: what each write answers, the last one again. */
    const meet = (held: Step[], ...writes: Array<boolean | TerminalActionResult>) => meetOn(true, held, ...writes)
    /** [read]: the engine's box is read, so that Harness tells what was sent before a Stop from what came after. */
    const meetOn = (read: boolean, held: Step[], ...writes: Array<boolean | TerminalActionResult>) => {
      vi.useFakeTimers()
      const gate = () => { let open!: () => void; const done = new Promise<void>(resolve => { open = resolve }); return { done, open } }
      const gates = new Map(held.map(step => [step, gate()] as const))
      const t = { running: true, hold: null as string | null, asked: [] as string[], onError: vi.fn(), onDelivery: vi.fn() }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let checks = 0
      const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session('claude'),
        // The Stop checks the process too, and never waits here.
        validateRuntime: async () => { if (checks++) return true; await gates.get('process')?.done; return t.running },
        beforeTeamWrite: async () => { await gates.get('look')?.done; return t.hold },
        injectTeam: async (_id, text) => { t.asked.push(text); await gates.get('write')?.done; return (writes.length > 1 ? writes.shift() : writes[0]) ?? true },
        inject: async () => true, capture: async () => claudeBox(''), onError: t.onError, onDelivery: t.onDelivery,
        ...(read ? { left: nothingLeft() } : {}),
        sendKey: async (_id, key) => { if (key === 'Escape') await gates.get('key')?.done; return true } }))
      const tick = (ms = 1) => vi.advanceTimersByTimeAsync(ms)
      return { ...t, controller, tick,
        answer: (next: Partial<Pick<typeof t, 'running' | 'hold'>>) => { Object.assign(t, next) },
        send: async (id = 'team:1') => { controller.submit('s1', id, id); await tick() },
        stop: async () => { controller.cancel('s1'); await tick() },
        go: async (step: Step) => { gates.get(step)!.open(); await tick() },
        events: (id = 'team:1') => t.onDelivery.mock.calls.map(([event]) => event).filter(event => event.deliveryId === id)
          .map(event => event.reason ? `${event.state} ${event.reason}` : event.state),
        logged: () => warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes('a Stop came first')) }
    }
    afterEach(() => vi.restoreAllMocks())

    it.each(['process', 'look'] as const)('in its checks (%s): it is not typed, and goes back', async (step) => {
      const t = meet([step])
      await t.send()
      await t.stop()
      await t.go(step)
      expect(t.events()).toEqual(['queued', 'rejected team_waiting_control'])
      expect(t.logged()).toHaveLength(1)
      await t.tick(1_000)
      expect(t.asked).toEqual([])
      t.controller.forget('s1')
    })

    it('in its checks, on an engine whose box is not read: it goes on once the key is in, typed and said as any other', async () => {
      const t = meetOn(false, ['look'])
      await t.send()
      await t.stop()
      await t.go('look')
      expect(t.asked).toEqual(['team:1'])
      t.controller.onTurnStarted('s1', 'team:1')
      expect(t.events()).toEqual(['queued', 'delivered', 'started'])
      t.controller.forget('s1')
    })

    // Typed ahead of that key, it could be cleared from the box unread.
    it.each([[true, 'process'], [true, 'look'], [false, 'process'], [false, 'look']] as const)('its box read (%s), in its checks (%s), its key still on its way as they end: it is not typed, and goes back; one sent after the Stop is typed after the key', async (read, step) => {
      const t = meetOn(read, [step, 'key'])
      await t.send()
      await t.stop()
      await t.send('team:2')
      await t.go(step)
      expect(t.events()).toEqual(['queued', 'rejected team_waiting_control'])
      expect(t.logged()).toHaveLength(1)
      await t.tick(1_000)
      expect(t.asked).toEqual([])
      await t.go('key')
      await t.tick(250)
      expect(t.asked).toEqual(['team:2'])
      expect(t.events('team:2')).toEqual(['queued', 'delivered'])
      expect(t.events()).toHaveLength(2)
      t.controller.forget('s1')
    })

    it.each<[string, Step, string]>([
      ['its look at the pane', 'look', 'team_waiting_draft'],
      ['its write', 'write', 'team_waiting_user'],
    ])('and that %s refuses then: it goes back with that reason, logged, and nobody is told', async (_what, step, reason) => {
      const t = meet([step], refused(reason))
      await t.send()
      await t.stop()
      if (step === 'look') t.answer({ hold: reason })
      await t.go(step)
      expect(t.events()).toEqual(['queued', `rejected ${reason}`])
      expect(t.logged()).toEqual([expect.stringContaining(reason)])
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    it('in its checks, its process gone since: it goes back', async () => {
      const t = meet(['process'])
      await t.send()
      await t.stop()
      t.answer({ running: false })
      await t.go('process')
      expect(t.events()).toEqual(['queued', 'rejected runtime_gone_pre_paste'])
      expect(t.asked).toEqual([])
      t.controller.forget('s1')
    })

    describe('as it waits for the pane\'s lease', () => {
      const unleased = refused(TERMINAL_LEASE_REFUSED)

      it('on an engine whose box is not read, it is typed once it has it, and said as any other', async () => {
        const t = meetOn(false, [], unleased, unleased, true)
        await t.send()
        await t.stop()
        await t.tick(500)
        expect(t.asked).toHaveLength(3)
        t.controller.onTurnStarted('s1', 'team:1')
        expect(t.events()).toEqual(['queued', 'delivered', 'started'])
        t.controller.forget('s1')
      })

      it.each([['still on its way', ['key']], ['in', []]] as const)('it is not asked for again, the key %s, and goes back', async (_when, held) => {
        const t = meet([...held], unleased, true)
        await t.send()
        await t.stop()
        await t.tick(250)
        expect(t.asked).toHaveLength(1)
        expect(t.events()).toEqual(['queued', 'rejected team_waiting_control'])
        expect(t.logged()).toHaveLength(1)
        if (held.length) await t.go('key')
        t.controller.forget('s1')
      })

      it.each([['after a Stop, its box not read', true], ['with no Stop', false]])('it goes back when it never has it, and nobody is told (%s)', async (_when, stop) => {
        const t = meetOn(!stop, [], unleased)
        await t.send()
        if (stop) await t.stop()
        await t.tick(16_000)
        expect(t.events()).toEqual(['queued', `rejected ${TERMINAL_LEASE_REFUSED}`])
        expect(t.onError).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })
    })

    // Its write may have typed it ahead of the key: that is as it was.
    it.each<[string, boolean | TerminalActionResult]>([
      ['typed', true], ['typed or not', false], ['perhaps typed', { state: 'unknown', dispatch: 'possibly_executed', reason: 'timeout' }],
      ['typed, its Enter not pressed', { state: 'unknown', dispatch: 'possibly_executed', reason: 'enter_withheld:permission_open' }],
    ])('%s by its write as the key went in, it is over, and never typed again', async (_what, answer) => {
      const t = meet(['write'], answer)
      await t.send()
      await t.stop()
      await t.go('write')
      await t.tick(60_000)
      expect(t.events()).toEqual(['queued', 'unknown cancelled_after_paste'])
      expect(t.controller.awaitingConfirmation('s1')).toBe(false)
      t.controller.forget('s1')
    })

    it.each<[string, Step, string[], (controller: SessionInputController) => void]>([
      ['a second Stop', 'look', ['queued', 'rejected team_waiting_control'], (controller) => controller.cancel('s1')],
      ['another conversation in the pane', 'look', ['queued', 'rejected team_waiting_control'], (controller) => controller.rebound('s1')],
      ['its mailbox taking it back', 'look', ['queued', 'rejected cancelled'], (controller) => { expect(controller.cancelDelivery('team:1')).toBe(true) }],
      ['its agent forgotten in its checks', 'look', ['queued', 'rejected agent_gone'], (controller) => controller.forget('s1')],
      ['its agent forgotten in its write', 'write', ['queued', 'unknown agent_gone'], (controller) => controller.forget('s1')],
    ])('then %s: it ends once, and what comes next is typed', async (_what, step, events, then) => {
      const t = meet([step])
      await t.send()
      await t.stop()
      then(t.controller)
      await t.tick()
      await t.go(step)
      await t.tick(1_000)
      expect(t.events()).toEqual(events)
      t.controller.onTurnStarted('s1', 'team:1')
      t.controller.onTurnEnded('s1')
      await t.send('team:2')
      expect(t.asked.at(-1)).toBe('team:2')
      expect(t.events('team:2')).toEqual(['queued', 'delivered'])
      t.controller.forget('s1')
    })
  })

  // The person stopped the agent, and what they had sent before that was typed and read all the same: only a Stop between the paste
  // and its Enter was seen (a real agy, #6050).
  describe('a message sent before a Stop, and typed nowhere yet', () => {
    const setup = (engine: 'claude' | 'codex' = 'claude') => {
      vi.useFakeTimers()
      const gate = new MoveGate(), typed: string[] = [], onError = vi.fn(), events: string[] = []
      const t = { screen: engine === 'claude' ? claudeBox('') : codexComposer('') as string | null, checked: async (): Promise<unknown> => null, write: async (): Promise<boolean | TerminalActionResult> => true, key: async (): Promise<boolean | TerminalActionResult> => true }
      const write = async (_id: string, text: string) => { const answer = await t.write(); if (answer === true && text !== 'another') typed.push(text); return answer }
      const deps: SessionInputDeps = { readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(engine), moveGate: gate,
        validateRuntime: async () => { await t.checked(); return true }, beforeTeamWrite: async () => null, inject: write, injectTeam: write, capture: async () => t.screen, onError,
        onDelivery: ({ deliveryId, state, reason }) => { events.push([deliveryId, state, reason].filter(Boolean).join(' ')) },
        sendKey: async (_id, key) => key === 'Escape' ? t.key() : true, left: nothingLeft() }
      const controller = new SessionInputController(engine === 'claude' ? untilStopped(deps) : deps)
      controller.setTurnOpen('s1', engine === 'claude')
      return { t, gate, typed, onError, events, controller, tick: (ms = 1) => vi.advanceTimersByTimeAsync(ms) }
    }
    type Run = ReturnType<typeof setup>
    const STOPPED = 'Not sent: you pressed Stop while it waited.'
    beforeEach(() => { for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
    afterEach(() => vi.restoreAllMocks())
    const held = <T,>(answer: T) => { let go!: () => void; const done = new Promise<T>(resolve => { go = () => resolve(answer) }); return { done, go } }

    /** Where it stands: what holds it there, and what lets it go on after the Stop. */
    const places: Array<[string, (r: Run) => Promise<() => unknown>]> = [
      ['in its checks', async (r) => { const check = held(null); r.t.checked = () => { r.t.checked = async () => null; return check.done }; return check.go }],
      ['as it waits for the pane\'s lease', async (r) => { r.t.write = async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED); return () => { r.t.write = async () => true } }],
      ['as it waits for words left in the box', async (r) => { r.t.write = async () => terminalActionNotStarted(LEFT_IN_BOX); return () => { r.t.write = async () => true } }],
      ['behind another being typed', async (r) => {
        const write = held(true)
        r.t.write = () => { r.t.write = async () => true; return write.done }
        r.controller.submit('s1', 'another')
        await r.tick()
        return write.go
      }],
      ['queued, as a caller holds the pane', async (r) => r.controller.acquireControl('s1', { forAnswer: true })!],
      ['held, as its agent changes host', async (r) => { r.gate.hold('h1'); return () => r.gate.release('h1') }],
      ['held by an earlier Stop', async (r) => {
        const key = held(true)
        r.t.key = () => { r.t.key = async () => true; return key.done }
        r.controller.cancel('s1')
        await r.tick()
        return key.go
      }],
    ]
    const keys: Array<[string, () => Promise<TerminalActionResult | boolean>]> = [['in', async () => true], ['refused', async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED)]]

    it.each(places.flatMap(([where, stand]) => keys.flatMap(([how, key]) => [1, 3].map((count) => [where, how, count, stand, key] as const))))(
      '%s, the Stop\'s key %s (%i of them): never typed, each told so once, in order, and one sent after is typed', async (where, how, count, stand, key) => {
        const r = setup(), told: unknown[][] = [], go = await stand(r)
        const mine = Array.from({ length: count }, (_, i) => `mine ${i}`)
        for (const text of mine) {
          r.controller.submit('s1', text, undefined, Object.assign((outcome: MessageOutcome) => { told.push([text, 'counted', outcome]) },
            { id: text, became: (...ending: [string, string?]) => { told.push([text, ...ending]) } }))
        }
        await r.tick()
        if (where !== 'held by an earlier Stop') r.t.key = key
        r.controller.cancel('s1')
        await r.tick()
        await go()
        r.controller.submit('s1', 'after it')
        await r.tick(3_000)
        expect(r.typed).toEqual(['after it'])
        expect(told).toEqual(mine.flatMap((text) => [[text, 'refused', STOPPED], [text, 'counted', 'cancelled']]))
        const refused = how === 'refused' && where !== 'held by an earlier Stop' ? ['Stop did not reach this agent.'] : []
        expect(r.onError.mock.calls.map(([, text]) => text).sort()).toEqual([...mine.map(() => STOPPED), ...refused].sort())
        r.controller.forget('s1')
      })

    it.each(places)('%s, a teammate\'s goes back to its mailbox, and any other delivery is over', async (_where, stand) => {
      for (const [id, over] of [['team:1', ['team:1 rejected team_waiting_control']], ['feature:1', ['feature:1 rejected cancelled', 'feature:1 unknown cancelled_after_paste']]] as const) {
        const r = setup(), go = await stand(r)
        r.controller.submit('s1', id, id)
        await r.tick()
        r.controller.cancel('s1')
        await r.tick()
        await go()
        await r.tick(3_000)
        expect(r.typed).toEqual([])
        const ends = r.events.filter((event) => event.startsWith(`${id} `) && !event.endsWith('queued'))
        expect(ends).toHaveLength(1)
        expect(over).toContain(ends[0])
        expect(r.onError).not.toHaveBeenCalled()
        r.controller.forget('s1')
      }
    })

    // Its Stop reads the screen first, and may press no key (#6069): the message was stopped all the same.
    it.each(places.slice(0, -1).flatMap(([where, stand]) => ([['nothing going on', codexComposer(''), []], ['its screen not read', null, ['Stop did not reach this agent.']]] as const)
      .map(([finds, screen, unsure]) => [where, finds, screen, unsure, stand] as const)))(
      '%s, Codex\'s Stop pressing no key, %s: never typed either, the person\'s told so and a teammate\'s back in its mailbox', async (_where, _finds, screen, unsure, stand) => {
        const r = setup('codex'), said = vi.fn(), go = await stand(r)
        r.controller.submit('s1', 'mine', undefined, said)
        r.controller.submit('s1', 'theirs', 'team:1')
        await r.tick()
        r.t.screen = screen
        r.controller.cancel('s1')
        await r.tick()
        await go()
        await r.tick(5_000)
        expect(r.typed).toEqual([])
        expect(said.mock.calls).toEqual([['cancelled']])
        expect(r.events.filter((event) => !event.endsWith('queued'))).toEqual(['team:1 rejected team_waiting_control'])
        expect(r.onError.mock.calls.map(([, text]) => text).sort()).toEqual([STOPPED, ...unsure].sort())
        r.t.screen = codexComposer('')
        r.controller.submit('s1', 'after it')
        await r.tick(3_000)
        expect(r.typed).toEqual(['after it'])
        r.controller.forget('s1')
      })

    // An agent's input is kept by what it was addressed to: its id, or its session's.
    it('one sent to the session of the agent the Stop names is told so too', async () => {
      const r = setup(), told = vi.fn(), { agentId } = session('claude')
      r.controller.submit(agentId, 'typed before', undefined)
      await r.tick(3_000)
      const release = r.controller.acquireControl('s1', { forAnswer: true })!
      r.controller.submit('s1', 'mine', undefined, told)
      r.controller.cancel(agentId)
      await r.tick()
      release()
      r.controller.onTurnEnded('s1')
      await r.tick(3_000)
      expect(r.typed).toEqual(['typed before'])
      expect(told.mock.calls).toEqual([['cancelled']])
      expect(r.onError.mock.calls).toEqual([['s1', STOPPED]])
      for (const id of ['s1', agentId]) r.controller.forget(id)
    })

    it('one taken back before the Stop is told so once', async () => {
      const r = setup(), release = r.controller.acquireControl('s1', { forAnswer: true })!
      r.controller.submit('s1', 'mine', 'feature:1')
      r.gate.hold('h1')
      r.controller.submit('s1', 'mine too', 'feature:2')
      for (const id of ['feature:1', 'feature:2']) expect(r.controller.cancelDelivery(id)).toBe(true)
      r.controller.cancel('s1')
      release()
      await r.gate.release('h1')
      await r.tick(3_000)
      expect(r.events.filter((event) => !event.endsWith('queued'))).toEqual(['feature:1 rejected cancelled', 'feature:2 rejected cancelled'])
      expect(r.typed).toEqual([])
      r.controller.forget('s1')
    })
  })

  // Settled as they were typed, nothing remembered the words an engine queued: at a Stop it put them back in its box, and the
  // person's next message was typed behind them (#6050).
  describe('a teammate\'s words not seen read, at a Stop', () => {
    const A = 'review 3f2a9c1', B = 'the build is red'
    /** An agent whose turn runs, with what the words left in its box ([left]) are told. [write]: what a teammate's write answers.
     *  Never Codex: its Stop's key is read from its screen first (#6069). */
    const running = (engine: 'claude' | 'commandcode' = 'claude', moveGate?: MoveGate) => {
      vi.useFakeTimers()
      const told: Array<string | readonly string[]> = [], events: string[] = [], typed: string[] = []
      /** `kept`: words typed whose Enter was held back are in the box, which `look` looks at. `holds`: which of them it still holds
       *  after a Stop: the last alone, or none of it once others were queued before it. `asked`: when it was, from the first. */
      const asked: number[] = [], box = nothingLeft()
      const t = { holds: async (texts: readonly string[]): Promise<readonly string[] | null> => texts.length > 1 ? [] : texts,
        write: async (): Promise<boolean | TerminalActionResult> => true, key: async (): Promise<boolean | TerminalActionResult> => true, kept: false,
        look: async (): Promise<LeftEnd> => ({ end: 'waits', reason: LEFT_IN_BOX }) }
      let n = 0
      const controller: SessionInputController = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => session(engine), moveGate,
        validateRuntime: async () => true, beforeTeamWrite: async () => null, inject: async (_id, text) => { typed.push(text); return true }, injectTeam: sayingTaken(() => controller, () => t.write()), onError: vi.fn(),
        onDelivery: ({ deliveryId, state, reason }) => { events.push([deliveryId, state, reason].filter(Boolean).join(' ')) },
        sendKey: async (_id, key) => { const done = await t.key(); told.push(key); return done },
        left: { look: () => t.look(), holds: (_id, texts) => { asked.push(Date.now()); return t.holds(texts) }, touch: () => {}, has: () => t.kept, keep: () => {}, stop: (id) => { box.stop(id); told.push('stop') }, going: box.going,
          back: (_session, texts) => { told.push(texts) }, turnStarted: async () => {}, stopped: () => t.kept && told.includes('stop'), entered: () => false, forget: () => {} } }))
      controller.setTurnOpen('s1', true)
      const tick = (ms = 300) => vi.advanceTimersByTimeAsync(ms)
      return { t, told, events, typed, asked, controller, tick,
        team: async (text: string, whose = '') => { controller.submit('s1', text, `team:${whose}${++n}`); await tick() },
        stop: async () => { controller.cancel('s1'); await tick() } }
    }
    type Running = ReturnType<typeof running>
    afterEach(() => vi.restoreAllMocks())

    it.each<[string, (r: Running) => Promise<void>, string[]]>([
      ['one', async (r) => { await r.team(A) }, [A]],
      ['two, in their order', async (r) => { await r.team(A); await r.team(B) }, [A, B]],
      ['the first read since', async (r) => { await r.team(A); await r.team(B); r.controller.onTurnStarted('s1', A) }, [B]],
      ['the same twice, one read since', async (r) => { await r.team(A); await r.team(A); r.controller.onTurnStarted('s1', A) }, [A]],
      ['a later one read since, and so those before it', async (r) => { await r.team(A); await r.team(B); await r.team('c'); r.controller.onTurnStarted('s1', B) }, ['c']],
      ['two read as one since', async (r) => { await r.team(A); await r.team(B); await r.team('c'); r.controller.onTurnStarted('s1', `${A}\n${B}`) }, ['c']],
      ['another turn begun since', async (r) => { await r.team(A); r.controller.onTurnStarted('s1', 'something else') }, [A]],
      // agy records a tab as four spaces: its turn was not known for that message's, which stayed on the list (#6050).
      ['one with a tab began the turn', async (r) => { r.controller.onTurnEnded('s1'); await r.team('a\tb'); r.controller.onTurnStarted('s1', 'a    b'); await r.team(B) }, [B]],
      ['one with a tab read since', async (r) => { await r.team('a\tb'); await r.team(B); r.controller.onTurnStarted('s1', 'a    b') }, [B]],
      ['two read as one since, a tab in each', async (r) => { await r.team('a\tb'); await r.team('c\td'); await r.team(B); r.controller.onTurnStarted('s1', 'a    b\nc    d') }, [B]],
      // Alike but for their spaces, they are read in their order: a turn is the first one's, and the next stays.
      ['two alike but for their spaces, one read since', async (r) => { await r.team('a\tb'); await r.team('a b'); r.controller.onTurnStarted('s1', 'a    b') }, ['a b']],
      ['two alike but for their spaces, the turn as the second is written', async (r) => { await r.team('a\tb'); await r.team('a    b'); r.controller.onTurnStarted('s1', 'a    b') }, ['a    b']],
      ['typed with no turn open, after one never seen read', async (r) => { await r.team(A); r.controller.onTurnEnded('s1'); await r.team(B) }, [B]],
      ['typed as its turn changed to the next', async (r) => {
        await r.team(A)
        r.controller.onTurnEnded('s1')
        r.t.write = async () => { r.controller.onTurnStarted('s1', 'something else'); return true }
        await r.team(B)
      }, [A, B]],
      ['with the person\'s own and a dial\'s between them', async (r) => {
        await r.team(A)
        r.controller.submit('s1', 'the person\'s')
        r.controller.submit('s1', 'the dial\'s', 'd1')
        await r.tick()
        await r.team(B)
      }, [A, B]],
      ['nine: the last eight', async (r) => { for (const text of '123456789') await r.team(text) }, [...'23456789']],
      ['one whose Enter was held back', async (r) => {
        r.t.write = async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'enter_withheld:permission_open' })
        await r.team(A)
      }, [A]],
    ])('%s: told once its key is in', async (_what, before, texts) => {
      const r = running()
      await before(r)
      expect(r.told).toEqual([])
      await r.stop()
      expect(r.told).toEqual(['stop', 'Escape', texts])
      // A second Stop finds no turn: it presses nothing, and they stay as told.
      await r.stop()
      expect(r.told).toEqual(['stop', 'Escape', texts, 'stop'])
      r.controller.forget('s1')
    })

    it.each<[string, (r: Running) => Promise<void>]>([
      ['nothing was sent', async () => {}],
      ['they were read', async (r) => { await r.team(A); r.controller.onTurnStarted('s1', A) }],
      ['two alike but for their spaces were read', async (r) => { await r.team('a\tb'); await r.team('a b'); r.controller.onTurnStarted('s1', 'a    b'); r.controller.onTurnStarted('s1', 'a b') }],
      ['the person\'s own alone', async (r) => { r.controller.submit('s1', A); await r.tick() }],
      ['a dial\'s alone', async (r) => { r.controller.submit('s1', A, 'd1'); await r.tick() }],
      ['the person\'s own was typed with no turn open since', async (r) => { await r.team(A); r.controller.onTurnEnded('s1'); r.controller.submit('s1', 'go on'); await r.tick() }],
      ['a dial\'s was typed with no turn open since', async (r) => { await r.team(A); r.controller.onTurnEnded('s1'); r.controller.submit('s1', 'go on', 'd1'); await r.tick() }],
      ['another conversation is in the pane', async (r) => { await r.team(A); r.controller.rebound('s1') }],
      ['its agent was forgotten', async (r) => { await r.team(A); r.controller.forget('s1') }],
      ['its write was refused', async (r) => { r.t.write = async () => ({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_draft' }); await r.team(A) }],
    ])('%s: nothing is told', async (_what, before) => {
      const r = running()
      await before(r)
      await r.stop()
      expect(r.told).toEqual(['stop', 'Escape'])
      r.controller.forget('s1')
    })

    it('read inside the engine\'s own envelope: it was read', async () => {
      const r = running()
      await r.team(A)
      await r.team(B)
      r.controller.onTurnStarted('s1', `<pasted_content id="04e3">\n${A}\n</pasted_content id="04e3">`)
      await r.tick()
      await r.stop()
      expect(r.told).toEqual(['stop', 'Escape', [B]])
      r.controller.forget('s1')
    })

    it('an engine never typed into at work queues nothing', async () => {
      const r = running('commandcode')
      r.controller.onTurnEnded('s1')
      await r.team(A)
      await r.stop()
      expect(r.told).toEqual(['stop', 'C-c'])
      r.controller.forget('s1')
    })

    it('its write ends once the key is in: told then', async () => {
      const r = running()
      await r.team(A)
      let done!: () => void
      r.t.write = async () => { await new Promise<void>((resolve) => { done = resolve }); return true }
      await r.team(B)
      await r.stop()
      expect(r.told).toEqual(['stop', 'Escape', [A]])
      done()
      await r.tick()
      expect(r.told.slice(3)).toEqual([[A, B]])
      r.controller.forget('s1')
    })

    it.each(['key', 'write'] as const)('its agent forgotten with the %s on its way: nothing is told', async (step) => {
      const r = running()
      await r.team(A)
      let done!: () => void
      const held = async () => { await new Promise<void>((resolve) => { done = resolve }); return true }
      r.t[step] = held
      if (step === 'write') await r.team(B)
      await r.stop()
      const before = [...r.told]
      r.controller.forget('s1')
      done()
      await r.tick()
      expect(r.told.slice(before.length)).toEqual(step === 'key' ? ['Escape'] : [])
    })

    it('its key never went in: nothing is told', async () => {
      const r = running()
      await r.team(A)
      r.t.key = async () => { throw new Error('the terminal is gone') }
      expect(await r.controller.cancelConfirmed('s1').catch(() => 'threw')).toBe('threw')
      expect(r.told).toEqual(['stop'])
      r.controller.forget('s1')
    })

    // Each engine does its own with what its box held. Taken for one's way on all of them, a message was kept and tried again both, or
    // gone from its box and lost, its sender told to look for it there (#6050).
    describe('the last one\'s Enter never went in', () => {
      const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
      const withheld = (r: Running, reason: string): TerminalActionResult => { r.t.kept = true; return { state: 'unknown', dispatch: 'possibly_executed', reason: `enter_withheld:${reason}` } }
      /** [text] typed and not entered at a Stop, by when that Stop came. */
      const held: Array<[string, (r: Running, text: string, whose?: string) => Promise<void>]> = [
        ['came as it was typed', async (r, text, whose) => {
          r.t.key = async () => { await wait(5); return true }
          r.t.write = async () => { r.controller.cancel('s1'); return withheld(r, 'stopped') }
          await r.team(text, whose)
        }],
        ['had its key in as it was typed', async (r, text, whose) => {
          r.t.write = async () => { r.controller.cancel('s1'); await wait(5); return withheld(r, 'stopped') }
          await r.team(text, whose)
        }],
        ['came while its Enter waited for a dialog', async (r, text, whose) => {
          r.t.write = async () => withheld(r, 'permission_open')
          await r.team(text, whose)
          await r.stop()
        }],
      ]

      it.each(held.flatMap(([when, hold]) => [[A], [A, B]].map((queued) => [when, queued, hold] as const)))(
        'the Stop %s, %j queued before it: it goes back to its mailbox, said and logged once, and only they are kept', async (_when, queued, hold) => {
          const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
          const r = running()
          for (const text of queued) await r.team(text)
          await hold(r, 'c')
          await r.tick(2_000)
          const own = r.events.filter((event) => event.startsWith(`team:${queued.length + 1} `) && !event.includes('queued'))
          expect(own).toEqual([`team:${queued.length + 1} rejected team_waiting_control`])
          expect(r.told.at(-1)).toEqual(queued)
          expect(warn.mock.calls.filter(([line]) => String(line).includes('a Stop came first'))).toHaveLength(1)
          // A second Stop finds no turn: they stay as told, and no more of them go back.
          await r.stop()
          expect(r.told.slice(-2)).toEqual([queued, 'stop'])
          expect(r.events.filter((event) => event.includes('rejected'))).toHaveLength(1)
          r.controller.forget('s1')
        })

      it('two Stops as it was typed: it alone goes back, once', async () => {
        const r = running()
        for (const text of [A, B]) await r.team(text)
        r.t.key = async () => { await wait(5); return true }
        r.t.write = async () => { r.controller.cancel('s1'); r.controller.cancel('s1'); return withheld(r, 'stopped') }
        await r.team('c')
        await r.tick(2_000)
        expect(r.told.at(-1)).toEqual([A, B])
        expect(r.events.filter((event) => event.includes('rejected'))).toEqual(['team:3 rejected team_waiting_control'])
        r.controller.forget('s1')
      })

      it.each(held)('the Stop %s, nothing queued before it: it is kept, and its sender reads what they read', async (_when, hold) => {
        const r = running()
        await hold(r, A)
        await r.tick(2_000)
        expect(r.events.at(-1)).toBe('team:1 unknown cancelled_after_paste')
        expect(r.told.at(-1)).toEqual([A])
        r.controller.forget('s1')
      })

      it.each(held)('the Stop %s, and its box let it go with nothing queued before it: it goes back to its mailbox, and nothing is kept', async (_when, hold) => {
        const r = running()
        r.t.holds = async () => []
        await hold(r, A)
        await r.tick(2_000)
        expect(r.events.filter((event) => !event.includes('queued'))).toEqual(['team:1 rejected team_waiting_control'])
        expect(r.told.at(-1)).toEqual([])
        r.controller.forget('s1')
      })

      it.each(held.flatMap(([when, hold]) => ([['alone', [B]], ['behind the other', [A, B]]] as const).map(([how, kept]) => [when, how, kept, hold] as const)))(
        'the Stop %s, another queued before it, and its box holds it %s: kept so, and never tried again', async (_when, _how, kept, hold) => {
          const r = running()
          r.t.holds = async () => kept
          await r.team(A)
          await hold(r, B)
          await r.tick(2_000)
          expect(r.events.at(-1)).toBe('team:2 unknown cancelled_after_paste')
          expect(r.told.at(-1)).toEqual(kept)
          await r.stop()
          expect(r.told.slice(-2)).toEqual([kept, 'stop'])
          r.controller.forget('s1')
        })

      // Typed with the person's own queued before it, it was taken for the only one there, and lost as theirs took its place.
      it.each<[string, string[], string]>([['it is gone from the box', [], 'rejected team_waiting_control'], ['it is there', [B], 'unknown cancelled_after_paste']])(
        'the person\'s own queued before it, and %s', async (_what, holds, over) => {
          const r = running()
          r.t.holds = async () => holds
          r.controller.submit('s1', 'from the person')
          await r.tick()
          await held[0][1](r, B)
          await r.tick(2_000)
          expect(r.events.at(-1)).toBe(`team:1 ${over}`)
          expect(r.told.at(-1)).toEqual(holds)
          r.controller.forget('s1')
        })

      describe('looked for in its box once the key is in', () => {
        /** [A] typed as a Stop came, its key in at once: from then, and what was said of it, and when. */
        const stopped = async (holds: (since: number) => readonly string[] | null, before?: string) => {
          const r = running()
          if (before) await r.team(before)
          const since = Date.now(), heard = r.events.length
          r.t.holds = async () => holds(Date.now() - since)
          r.t.write = async () => { r.controller.cancel('s1'); return withheld(r, 'stopped') }
          r.controller.submit('s1', A, 'team:last')
          await r.tick(1)
          return { ...r, since, said: () => r.events.slice(heard).filter((event) => !event.endsWith('queued')) }
        }
        const BACK = ['team:last rejected team_waiting_control'], KEPT = ['team:last unknown cancelled_after_paste']

        it('gone from it, it is believed at the first look', async () => {
          const r = await stopped(() => [])
          await r.tick(5_000)
          expect(r.said()).toEqual(BACK)
          expect(r.asked).toHaveLength(1)
        })

        it.each<[string, number, readonly string[] | null]>([['still there', 700, [A]], ['unread', 700, null], ['unread', 2_700, null]])('%s for the first %i ms, and gone from it then: it goes back', async (_what, until, first) => {
          const r = await stopped((ms) => ms < until ? first : [])
          await r.tick(5_000)
          expect(r.said()).toEqual(BACK)
          expect(r.told.at(-1)).toEqual([])
        })

        it.each<[string, number, (since: number) => readonly string[] | null]>([
          ['still there for a second', 900, () => [A]], ['unread for three', 2_900, () => null], ['unread for two, and there then', 1_900, (ms) => ms < 2_000 ? null : [A]],
        ])('%s: it is kept, and looked for no more', async (_what, until, holds) => {
          const r = await stopped(holds, B)
          await r.tick(until)
          expect(r.said()).toEqual([])
          await r.tick(600)
          expect(r.said()).toEqual(KEPT)
          expect(r.told.at(-1)).toEqual([A])
          const looks = r.asked.length
          await r.tick(60_000)
          expect(r.asked).toHaveLength(looks)
        })

        it('nothing else is typed until that is known', async () => {
          const r = await stopped(() => [A])
          r.controller.submit('s1', 'go on')
          await r.tick(900)
          expect(r.typed).toEqual([])
          await r.tick(1_000)
          expect(r.said()).toEqual(KEPT)
          expect(r.typed).toEqual(['go on'])
          r.controller.forget('s1')
        })

        it('a second Stop meanwhile, which finds no turn, takes nothing back of the first', async () => {
          const r = await stopped((ms) => ms < 700 ? [A] : [])
          r.controller.cancel('s1')
          await r.tick(5_000)
          expect(r.said()).toEqual(BACK)
        })

        it.each<[string, (r: Running) => void, string[]]>([
          ['its agent is forgotten', (r) => r.controller.forget('s1'), ['team:last unknown agent_gone']],
          ['its agent is in another conversation', (r) => r.controller.rebound('s1'), KEPT],
          // The person's own Enter in the terminal: tried again, it would be read twice.
          ['its turn begins', (r) => r.controller.onTurnStarted('s1', A), KEPT],
        ])('%s meanwhile: it is over, and nothing is kept of it', async (_what, then, over) => {
          for (const during of ['before a look', 'in a look']) {
            const r = await stopped(() => { if (during === 'in a look') then(r); return during === 'in a look' ? [A] : [] })
            const told = r.told.length
            if (during === 'before a look') then(r)
            await r.tick(5_000)
            expect(r.said(), during).toEqual(over)
            expect(r.told.slice(told), during).toEqual([])
            expect(r.asked.length, during).toBe(during === 'in a look' ? 1 : 0)
            r.controller.forget('s1')
          }
        })
      })

      it('those before it were read as it waited: it is kept', async () => {
        const r = running()
        await r.team(A)
        r.t.write = async () => withheld(r, 'permission_open')
        await r.team(B)
        r.controller.onTurnStarted('s1', A)
        await r.stop()
        await r.tick(2_000)
        expect(r.events.at(-1)).toBe('team:2 unknown cancelled_after_paste')
        expect(r.told.at(-1)).toEqual([B])
        r.controller.forget('s1')
      })

      it.each<[string, LeftEnd, string]>([
        ['its Enter went in at last', { end: 'sent', result: { state: 'succeeded', dispatch: 'executed' } }, 'typed_mid_turn'],
        ['the box let it go, entered by hand say', { end: 'gone' }, 'dispatch_ambiguous'],
      ])('%s: it is one of those the engine queued', async (_what, end, over) => {
        const r = running()
        await r.team(A)
        r.t.write = async () => withheld(r, 'permission_open')
        await r.team(B)
        r.t.look = async () => end
        await r.tick(2_000)
        await r.stop()
        expect(r.told.at(-1)).toEqual([A, B])
        expect(r.events.at(-1)).toBe(`team:2 unknown ${over}`)
        r.controller.forget('s1')
      })

      // A program's words for the person are theirs: stopped, never sent by Harness.
      it.each(held)('the Stop %s, and it is a program\'s reply for the person: it is over', async (_when, hold) => {
        const r = running()
        await r.team(A)
        await hold(r, 'yes, ship it', 'reply:')
        await r.tick(2_000)
        expect(r.events.at(-1)).toBe('team:reply:2 unknown cancelled_after_paste')
        expect(r.told.at(-1)).toEqual([A])
        expect(r.asked).toEqual([])
        r.controller.forget('s1')
      })

      const unsure = terminalActionPossiblyExecuted('tmux key input did not complete')
      // Nothing moved: it alone is kept, those the engine queued being there still.
      it.each<[string, (r: Running) => () => Promise<boolean | TerminalActionResult>, string, string[][]]>([
        ['the Stop\'s key could not be pressed', () => async () => { await wait(5); throw new Error('the terminal is gone') }, 'cancelled_after_paste', [[B]]],
        ['the Stop\'s key had no lease', () => async () => { await wait(5); return terminalActionNotStarted(TERMINAL_LEASE_REFUSED) }, 'cancelled_after_paste', [[B]]],
        ['the pane\'s host refused the Stop\'s key', () => async () => { await wait(5); return terminalActionRejected('no') }, 'cancelled_after_paste', [[B]]],
        ['its agent was forgotten with the key on its way', (r) => async () => { r.controller.forget('s1'); return true }, 'agent_gone', []],
      ])('%s: it is over, its box not looked at, and only what is there is kept', async (_what, key, over, kept) => {
        const r = running()
        await r.team(A)
        r.t.key = key(r)
        r.t.write = async () => { r.controller.cancel('s1'); return withheld(r, 'stopped') }
        await r.team(B)
        await r.tick(2_000)
        expect(r.events.at(-1)).toBe(`team:2 unknown ${over}`)
        expect(r.told.filter((said) => typeof said !== 'string')).toEqual(kept)
        expect(r.asked).toEqual([])
        r.controller.forget('s1')
      })

      it('the Stop\'s key refused before its write ended: the same', async () => {
        const r = running()
        await r.team(A)
        r.t.key = async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
        r.t.write = async () => { r.controller.cancel('s1'); await wait(5); return withheld(r, 'stopped') }
        await r.team(B)
        await r.tick(2_000)
        expect(r.events.at(-1)).toBe('team:2 unknown cancelled_after_paste')
        expect(r.told.filter((said) => typeof said !== 'string')).toEqual([[B]])
        expect(r.asked).toEqual([])
        r.controller.forget('s1')
      })

      // The box says what the key did.
      it.each<[string, TerminalActionResult | boolean]>([['nothing said whether the Stop\'s key went in', unsure], ['the same, said by a legacy embedder', false]])(
        '%s: it is looked for as after one that did', async (_what, answer) => {
          for (const [holds, over] of [[[], 'rejected team_waiting_control'], [[B], 'unknown cancelled_after_paste']] as const) {
            const r = running()
            r.t.holds = async () => holds
            await r.team(A)
            r.t.key = async () => { await wait(5); return answer }
            r.t.write = async () => { r.controller.cancel('s1'); return withheld(r, 'stopped') }
            await r.team(B)
            await r.tick(2_000)
            expect(r.events.at(-1)).toBe(`team:2 ${over}`)
            expect(r.told.at(-1)).toEqual(holds.length ? [B] : [A])
            r.controller.forget('s1')
          }
        })

      // It waited for the key's cancel, which a forgotten agent's no longer told: a move's hold behind it was never let go.
      it('its agent forgotten as it waits for the Stop\'s key: its write ends, and the move that delivered it lets the agent go', async () => {
        const gate = new MoveGate(), r = running('claude', gate)
        await r.team(A)
        gate.hold('h1')
        r.t.key = () => new Promise<boolean>(() => {})
        r.t.write = async () => { r.controller.cancel('s1'); return withheld(r, 'stopped') }
        await r.team(B)
        void gate.release('h1')
        await r.tick(1_000)
        expect(gate.holding('h1')).toBe(true)
        r.controller.forget('s1')
        await r.tick(6_000)
        expect(r.events.at(-1)).toBe('team:2 unknown agent_gone')
        expect(gate.holding('h1')).toBe(false)
      })
    })
  })

  it('reports the original legacy cancellation error for a vanished process', async () => {
    const onError = vi.fn()
    const sendKey = vi.fn(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => false,
      inject: async () => true, sendKey, onError,
    })
    controller.cancel('s1')
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('s1', 'This agent process is no longer running.'))
    expect(sendKey).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('keeps accepted Command Code delivery until the delayed transcript identifies its start', async () => {
    vi.useFakeTimers()
    const onDelivery = vi.fn()
    const sendKey = vi.fn(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'), validateRuntime: async () => true,
      inject: async () => true, sendKey, capture: async () => 'Thinking… esc to interrupt',
      onError: vi.fn(), onDelivery,
    })
    controller.submit('s1', 'long thinking task', 'delivery-commandcode')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered'])
    expect(sendKey).not.toHaveBeenCalled()
    controller.onTurnStarted('s1', 'long thinking task')
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-commandcode', state: 'started' })
    controller.forget('s1')
  })

  it('does not invent rejection when a turn begins during pre-paste validation', async () => {
    let resolve!: (valid: boolean) => void
    const onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'),
      validateRuntime: () => new Promise<boolean>(done => { resolve = done }),
      inject: async () => true, sendKey: async () => true, onError: vi.fn(), onDelivery,
    })
    controller.submit('s1', 'lamp followup', 'delivery-followup')
    controller.onTurnStarted('s1', 'a different local turn')
    resolve(true)
    await vi.waitFor(() => expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered']))
    controller.onTurnStarted('s1', 'lamp followup')
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-followup', state: 'started' })
    controller.forget('s1')
  })

  it('settles a Claude Code delivery as the follow-up of a turn that began during its pre-paste validation', async () => {
    let resolve!: (valid: boolean) => void
    const onDelivery = vi.fn()
    const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'),
      validateRuntime: () => new Promise<boolean>(done => { resolve = done }),
      inject: sayingTaken(() => controller, async () => true), sendKey: async () => true, onError: vi.fn(), onDelivery,
    })
    controller.submit('s1', 'lamp followup', 'delivery-followup')
    controller.onTurnStarted('s1', 'a different local turn')
    resolve(true)
    // Typed into that running turn, Claude Code holds it as the turn's follow-up: written, its own turn never seen.
    await vi.waitFor(() => expect(onDelivery.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'delivered', 'unknown']))
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'delivery-followup', state: 'unknown', reason: 'typed_mid_turn' })
    controller.forget('s1')
  })
})

describe('what became of a person\'s message, for its measurement', () => {
  afterEach(() => vi.useRealTimers())

  function setup(overrides: Partial<ConstructorParameters<typeof SessionInputController>[0]> = {}) {
    const onError = vi.fn(), onSubmitted = vi.fn()
    const inject = vi.fn<(...args: unknown[]) => Promise<boolean | TerminalActionResult>>(async () => true)
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true, inject, sendKey: async () => true,
      capture: async () => claudeBox(''), onError, onSubmitted, ...overrides })
    const said: string[] = []
    const receipt = (outcome: string) => { said.push(outcome) }
    return { controller, inject, onError, onSubmitted, said, receipt }
  }

  it('started once its turn begins, and said once', async () => {
    const { controller, onSubmitted, said, receipt } = setup()
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled())
    expect(said).toEqual([])
    controller.onTurnStarted('s1', 'hello')
    controller.onTurnEnded('s1')
    controller.onTurnStarted('s1', 'hello')
    expect(said).toEqual(['started'])
    controller.forget('s1')
  })

  // The write goes on past its Enter, for the key that may follow it (core/input.ts).
  it('started by a turn of its own that begins while it is written, which nothing awaits then', async () => {
    const { controller, inject, onSubmitted, said, receipt } = setup()
    inject.mockImplementation(async () => { controller.onTurnStarted('s1', 'hello\n'); return true })
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    expect(said).toEqual(['started'])
    expect(controller.awaitingConfirmation('s1')).toBe(false)
    // The same text again awaits a turn of its own: that one began before it was typed, and another's says nothing of it.
    for (const [sent, began] of [[2, null], [3, 'something else']] as const) {
      controller.onTurnEnded('s1')
      inject.mockImplementation(async () => { if (began) controller.onTurnStarted('s1', began); return true })
      controller.submit('s1', 'hello')
      await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(sent))
      expect(controller.awaitingConfirmation('s1')).toBe(true)
    }
    controller.forget('s1')
  })

  it('a turn that begins while it is written is the message\'s typed before it, when that one awaited it', async () => {
    const { controller, inject, onSubmitted, receipt, said } = setup()
    const later: string[] = []
    controller.submit('s1', 'continue', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    inject.mockImplementation(async () => { controller.onTurnStarted('s1', 'continue'); return true })
    controller.submit('s1', 'continue', undefined, (outcome) => { later.push(outcome) })
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(2))
    expect(said).toEqual(['started'])
    expect(later).toEqual([])
    expect(controller.awaitingConfirmation('s1')).toBe(true)
    controller.forget('s1')
  })

  it('cancelled by a Stop while it is written, which the next message knows nothing of', async () => {
    const { controller, inject, onSubmitted, said, receipt } = setup(untilStopped({ sendKey: async () => true }))
    inject.mockImplementationOnce(async () => controller.cancelConfirmed('s1'))
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(said).toEqual(['cancelled']))
    expect(controller.awaitingConfirmation('s1')).toBe(false)
    expect(onSubmitted).not.toHaveBeenCalled()
    await new Promise((settle) => setTimeout(settle, 0))
    controller.submit('s1', 'hello again')
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    expect(controller.awaitingConfirmation('s1')).toBe(true)
    controller.forget('s1')
  })

  it('a turn that is not the one typed leaves it unknown', async () => {
    const { controller, onSubmitted, said, receipt } = setup({ getSession: () => session('commandcode') })
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled())
    controller.onTurnStarted('s1', 'something else')
    expect(said).toEqual(['prompt_mismatch'])
    controller.forget('s1')
  })

  it('typed while a turn runs, it is taken when that turn ends; one typed after it settles the first', async () => {
    const { controller, onSubmitted, said, receipt } = setup()
    const later: string[] = []
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'first', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    controller.submit('s1', 'second', undefined, (outcome) => { later.push(outcome) })
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(2))
    expect(said).toEqual(['taken'])
    controller.onTurnEnded('s1')
    expect(later).toEqual(['taken'])
    controller.forget('s1')
  })

  /** An agy showing [screen], its keys counted. */
  const agy = (screen: string) => {
    const sendKey = vi.fn(async () => true)
    return { sendKey, ...setup({ getSession: () => session('agy'), capture: async () => agyScreen(screen), sendKey }) }
  }

  it('typed at once into a working agy, it is taken when that turn ends, and its own turn says nothing more (#6050)', async () => {
    vi.useFakeTimers()
    const { controller, inject, sendKey, onError, said, receipt } = agy('working-queued-1.6.3-110x32')
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'Note typed what is this?', undefined, receipt)
    await vi.advanceTimersByTimeAsync(1)
    expect(inject).toHaveBeenCalledExactlyOnceWith('h1', 'Note typed what is this?', undefined, expect.any(Object), undefined)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(said).toEqual([])
    controller.onTurnEnded('s1')
    controller.onTurnStarted('s1', 'Note typed what is this?')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(said).toEqual(['taken'])
    for (const never of [sendKey, onError]) expect(never).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('one agy reads joined to the person\'s own leaves it unknown, with no key and no error, and the next goes at once (#6050)', async () => {
    vi.useFakeTimers()
    const { controller, inject, sendKey, onError, said, receipt } = agy('working-tool-1.6.3-110x32')
    controller.submit('s1', 'from the app', undefined, receipt)
    await vi.advanceTimersByTimeAsync(1)
    controller.onTurnStarted('s1', 'mine, queued\nfrom the app')
    controller.submit('s1', 'the next')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(said).toEqual(['prompt_mismatch'])
    expect(inject.mock.calls.map(([, text]) => text)).toEqual(['from the app', 'the next'])
    for (const never of [sendKey, onError]) expect(never).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  // Two blind Enters went to an agy whose turn was not seen in 8 s, which sent whatever the person had typed there since.
  it('no turn of agy\'s seen, and the person\'s new draft in its box: no Enter and no error (#6050)', async () => {
    vi.useFakeTimers()
    const { controller, sendKey, onError, said, receipt } = agy('draft-1.6.3-42x18')
    controller.submit('s1', 'from the app', undefined, receipt)
    await vi.advanceTimersByTimeAsync(120_000)
    for (const never of [sendKey, onError]) expect(never).not.toHaveBeenCalled()
    expect(said).toEqual(['taken'])
    controller.forget('s1')
  })

  // What the pane shows then may be a permission, which an Enter answers.
  it('no turn of agy\'s seen, and its pane not read: no Enter, and the person is told (#6050)', async () => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const { controller, onError, said, receipt } = setup({ getSession: () => session('agy'), capture: async () => null, sendKey })
    controller.submit('s1', 'from the app', undefined, receipt)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sendKey).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledExactlyOnceWith('s1', 'The message delivery could not be confirmed. Check the agent before trying again.')
    expect(said).toEqual(['ambiguous'])
    controller.forget('s1')
  })

  // One look, 8 s after its Enter, met a capture that failed: a message agy had taken was said to be lost.
  it.each(['agy', 'claude', 'codex'] as const)('its pane not read once: %s is looked at again, no Enter, and nobody is told (#6050)', async (engine) => {
    vi.useFakeTimers()
    const sendKey = vi.fn(async () => true)
    const empty = { agy: agyScreen('idle-after-turn-1.6.3-110x32'), claude: claudeBox(''), codex: codexComposer('') }[engine]
    const capture = vi.fn(async (): Promise<string | null> => empty).mockResolvedValueOnce(null)
    const { controller, onError, said, receipt } = setup({ getSession: () => session(engine), capture, sendKey })
    controller.submit('s1', 'from the app', undefined, receipt)
    await vi.advanceTimersByTimeAsync(120_000)
    for (const never of [sendKey, onError]) expect(never).not.toHaveBeenCalled()
    expect(said).toEqual(['taken'])
    controller.forget('s1')
  })

  it('no turn of agy\'s seen, and the message still in its box: two Enters, 8 s apart, then the person is told (#6050)', async () => {
    vi.useFakeTimers()
    const { controller, sendKey, onError, said, receipt } = agy('draft-1.6.3-42x18')
    controller.submit('s1', 'half a thought', undefined, receipt)
    await vi.advanceTimersByTimeAsync(7_900)
    expect(sendKey).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(sendKey).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sendKey.mock.calls).toEqual([['h1', 'Enter', expect.any(Function)], ['h1', 'Enter', expect.any(Function)]])
    expect(onError).toHaveBeenCalledExactlyOnceWith('s1', 'The agent did not accept the message. Please try again.')
    expect(said).toEqual(['not_submitted'])
    controller.forget('s1')
  })

  it('taken once it left the composer, without a turn seen yet', async () => {
    vi.useFakeTimers()
    const { controller, onError, said, receipt } = setup()
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(onError).not.toHaveBeenCalled()
    expect(said).toEqual(['taken'])
    controller.forget('s1')
  })

  it.each([
    ['not_submitted', { capture: async (): Promise<string> => claudeBox('hello') }],
    ['ambiguous', { capture: async (): Promise<string> => 'Sign in required' }],
  ] as const)('%s when the person is told so after the paste', async (outcome, overrides) => {
    vi.useFakeTimers()
    const { controller, onError, said, receipt } = setup(overrides)
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(said).toEqual([outcome])
    controller.forget('s1')
  })

  it.each([
    ['runtime_gone', { validateRuntime: async (): Promise<boolean> => false }],
    ['held', { inject: async (): Promise<TerminalActionResult> => ({ state: 'failed', dispatch: 'not_started', reason: 'permission_open' }) }],
    ['withheld', { inject: async (): Promise<TerminalActionResult> => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'enter_withheld:permission_open' }) }],
    ['paste_failed', { inject: async (): Promise<boolean> => false }],
  ] as const)('%s, refused at the paste', async (outcome, overrides) => {
    const { controller, onError, said, receipt } = setup(overrides)
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    expect(said).toEqual([outcome])
    controller.forget('s1')
  })

  it('agent_gone for a harness not there, at once or when its turn in the queue comes', () => {
    let there = true
    const { controller, said, receipt, inject } = setup({ getSession: () => there ? session('commandcode') : undefined })
    controller.setTurnOpen('s1', true)
    controller.submit('s1', 'queued', undefined, receipt)
    expect(said).toEqual([])
    there = false
    controller.onTurnEnded('s1')
    expect(said).toEqual(['agent_gone'])
    const now: string[] = []
    controller.submit('s1', 'to nobody', undefined, (o) => { now.push(o) })
    expect(now).toEqual(['agent_gone'])
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('queue_full past the queue\'s 8, queue_expired after its 5 minutes, agent_gone for one left when it goes', async () => {
    vi.useFakeTimers()
    const { controller, inject } = setup({ getSession: () => session('commandcode') })
    controller.setTurnOpen('s1', true)
    const outcomes: string[][] = Array.from({ length: 9 }, () => [])
    for (let i = 0; i < 9; i++) controller.submit('s1', `m${i}`, undefined, (o) => { outcomes[i]!.push(o) })
    expect(outcomes[8]).toEqual(['queue_full'])
    expect(outcomes.slice(0, 8).flat()).toEqual([])
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1)
    const fresh: string[] = []
    controller.submit('s1', 'fresh', undefined, (o) => { fresh.push(o) })
    expect(outcomes.slice(0, 8)).toEqual(Array.from({ length: 8 }, () => ['queue_expired']))
    expect(fresh).toEqual([])
    controller.forget('s1')
    expect(fresh).toEqual(['agent_gone'])
    expect(inject).not.toHaveBeenCalled()
  })

  it('cancelled by the person, and ambiguous for a harness gone while it waited', async () => {
    const pane = workingLater(), { controller, onSubmitted, said, receipt } = setup(pane.deps)
    controller.submit('s1', 'one', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    pane.work()
    expect(await controller.cancelConfirmed('s1')).toBe(true)
    expect(said).toEqual(['cancelled'])

    const later: string[] = []
    controller.submit('s1', 'two', undefined, (o) => { later.push(o) })
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(2))
    controller.forget('s1')
    expect(later).toEqual(['ambiguous'])
  })

  it('a write that throws is unknown, and fails as before', async () => {
    const { controller, said, receipt } = setup({ inject: async () => { throw new Error('PRIVATE') } })
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(said).toEqual(['ambiguous']))
    controller.forget('s1')
  })

  it('a receipt that throws changes nothing about the message', async () => {
    const { controller, onSubmitted, onError, inject } = setup()
    const receipt = vi.fn(() => { throw new Error('measurement broke') })
    controller.submit('s1', 'hello', undefined, receipt)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled())
    controller.onTurnStarted('s1', 'hello')
    controller.onTurnEnded('s1')
    expect(receipt).toHaveBeenCalledTimes(1)
    expect(inject).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
    controller.forget('s1')
  })
})

// The app that sent a message puts its text back when it did not go, so each must hear exactly one ending, and a second copy
// of one not answered yet or sent, sent again after a lost connection, must never be typed too (#6057).
describe('a message the app gave an id', () => {
  afterEach(() => vi.useRealTimers())
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const GONE = 'This harness is no longer available.'
  const NOT_RUNNING = 'This agent process is no longer running.'
  const NOT_ACCEPTED = 'The agent did not accept the message. Please try again.'
  const NOT_CONFIRMED = 'The message delivery could not be confirmed. Check the agent before trying again.'

  /** One message's receipt, and all it was told, in order. */
  const message = (id: string | undefined = 'm1') => {
    const said: unknown[][] = []
    const receipt: MessageReceipt = Object.assign((...ending: [MessageOutcome, string?]) => { said.push(ending) }, {
      id, waits: (words: string) => { said.push(['waits', words]) }, became: (...ending: [string, string?]) => { said.push(ending.filter((part) => part !== undefined)) } })
    return { said, receipt }
  }

  function setup(engine: Parameters<typeof session>[0] = 'claude', over: Partial<SessionInputDeps> = {}) {
    vi.useFakeTimers()
    let there = true, land = () => {}
    const pane = workingLater()
    // Each paste is taken, and its engine says so a moment after, as Claude Code's prompt hook does (core/main.ts `onPromptHook`).
    const onError = vi.fn(), gate = new MoveGate(), inject = vi.fn<SessionInputDeps['inject']>(async () => { setTimeout(() => controller.promptTaken('h1')); return true })
    const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => there ? session(engine) : undefined, validateRuntime: async () => true, inject, ...pane.deps, onError, moveGate: gate, ...over })
    const first = message()
    return { controller, inject, onError, gate, said: first.said, work: pane.work,
      send: () => controller.submit('s1', 'hello', undefined, first.receipt),
      /** The next paste waits for `land`. */
      hang: () => { inject.mockImplementationOnce(() => new Promise<boolean>(resolve => { land = () => resolve(true) })) },
      land: () => land(), leave: () => { there = false } }
  }
  type Run = ReturnType<typeof setup>
  /** A Stop of its turn, drawn from here on. */
  const stop = (t: Run) => { t.work(); return t.controller.cancelConfirmed('s1') }

  it.each<[string, Parameters<typeof session>[0], (t: Run) => void, (t: Run) => unknown]>([
    ['queued behind a turn', 'cursor', t => t.controller.setTurnOpen('s1', true), t => t.controller.onTurnEnded('s1')],
    ['held by a move', 'claude', t => t.gate.hold('h1'), t => t.gate.release('h1')],
    ['being typed', 'claude', t => t.hang(), t => t.land()],
    ['typed and awaiting its turn', 'claude', () => {}, () => {}],
  ])('a message whose id is not answered yet is typed once: %s', async (_where, engine, before, after) => {
    const t = setup(engine), again = message()
    before(t)
    t.send()
    await pass(0)
    t.controller.submit('s1', 'hello', undefined, again.receipt)
    await after(t)
    await pass(1_000)
    t.controller.onTurnStarted('s1', 'hello')
    t.controller.onTurnEnded('s1')
    await pass(60_000)
    expect(t.inject).toHaveBeenCalledTimes(1)
    expect(t.said).toEqual([['started']])
    expect(again.said).toEqual([])
    t.controller.forget('s1')
  })

  it('an id is its agent\'s, and a message without one is never dropped', () => {
    const { controller } = setup()
    expect(controller.take('a1', undefined)).toBeUndefined()
    const first = message(), taken = controller.take('a1', first.receipt)!
    expect(controller.take('a1', message().receipt)).toBeNull()
    expect(controller.take('a1', message('m2').receipt)).not.toBeNull()
    expect(controller.take('a2', message().receipt)).not.toBeNull()
    for (let i = 0; i < 2; i++) expect(controller.take('a1', () => {})).toBeTypeOf('function')
    taken('cancelled')
    taken('started')
    taken.waits!('too late')
    taken.became!('sent')
    expect(first.said).toEqual([['cancelled']])
    expect(controller.take('a1', message().receipt)).not.toBeNull()
  })

  // #6217: words still in the prompt went in with a later message (lib/sessionInput.ts `ownWords`): that one is sent after all,
  // said once, and a copy sent again hears so. No other ending is followed by anything.
  it.each<[string, (taken: MessageReceipt) => void, unknown[]]>([
    ['told in_prompt', (taken) => taken.became!('in_prompt', 'still waits'), ['in_prompt', 'still waits']],
    ['withheld', (taken) => taken('withheld', 'still waits'), ['withheld', 'still waits']],
  ])('an ending in the prompt may be followed by one sent, and a copy sent again then hears sent: %s', (_how, end, said) => {
    const { controller } = setup(), first = message(), taken = controller.take('a1', first.receipt)!
    end(taken)
    taken.became!('sent')
    taken.became!('sent')
    expect(first.said).toEqual([said, ['sent']])
    const copy = message()
    expect(controller.take('a1', copy.receipt)).toBeNull()
    expect(copy.said).toEqual([['sent']])
    const refused = message('m2'), other = controller.take('a1', refused.receipt)!
    other.became!('refused', 'no')
    other.became!('sent')
    expect(refused.said).toEqual([['refused', 'no']])
  })

  // The words of one a running turn took may be nowhere in the conversation yet, so the app that lost its answer sends it again.
  it.each<[string, unknown[][], (t: Run) => unknown]>([
    ['its turn began', [['started']], t => t.controller.onTurnStarted('s1', 'hello')],
    ['it left the composer', [['taken']], () => pass(120_000)],
    ['a running turn took it', [['sent']], () => {}],
    ['and that turn ended', [['sent'], ['taken']], t => t.controller.onTurnEnded('s1')],
    ['and the person stopped that turn', [['sent'], ['cancelled']], stop],
  ])('a copy of a message already sent is answered sent, and not typed: %s', async (_how, said, drive) => {
    const t = setup(), copies = [message(), message()]
    t.controller.setTurnOpen('s1', said[0]![0] === 'sent')
    t.send()
    await pass(0)
    await drive(t)
    for (const { receipt } of copies) t.controller.submit('s1', 'hello', undefined, receipt)
    await pass(120_000)
    expect(t.said).toEqual(said)
    // Told, and counted as nothing: it is the message counted already.
    expect(copies.map(copy => copy.said)).toEqual([[['sent']], [['sent']]])
    expect(t.inject).toHaveBeenCalledTimes(1)
    t.controller.forget('s1')
  })

  it('the last 256 ids are kept, the oldest sent one going first, and never one not answered yet', () => {
    const { controller } = setup(), waiting = message('waiting')
    controller.take('a1', waiting.receipt)
    for (let i = 0; i < 256; i++) controller.take('a1', message(`m${i}`).receipt)!('started')
    expect(controller.take('a1', message('waiting').receipt)).toBeNull()
    expect(controller.take('a1', message('m1').receipt)).toBeNull()
    expect(controller.take('a1', message('m0').receipt)).not.toBeNull()
  })

  it.each<[string, MessageOutcome, string | undefined, (t: Run) => unknown, Parameters<typeof session>[0]?, Partial<SessionInputDeps>?]>([
    ['its turn begins', 'started', undefined, async t => { t.send(); await pass(0); t.controller.onTurnStarted('s1', 'hello') }],
    ['it left the composer', 'taken', undefined, async t => { t.send(); await pass(120_000) }],
    ['another turn began', 'prompt_mismatch', undefined, async t => { t.send(); await pass(0); t.controller.onTurnStarted('s1', 'something else') }, 'commandcode'],
    ['a turn ended that none saw begin', 'turn_ended', undefined, async t => { t.send(); await pass(0); t.controller.onTurnEnded('s1') }],
    ['the person stopped it', 'cancelled', undefined, async t => { t.send(); await pass(0); await stop(t) }],
    ['no such harness', 'agent_gone', GONE, t => { t.leave(); t.send() }],
    ['gone when its turn in the queue came', 'agent_gone', GONE, t => {
      t.controller.setTurnOpen('s1', true); t.send(); t.leave(); t.controller.onTurnEnded('s1') }, 'commandcode'],
    ['gone when its turn to be typed came', 'agent_gone', GONE, async t => {
      t.hang(); t.controller.submit('s1', 'before it'); await pass(0); t.send(); t.leave(); t.land(); await pass(0) }],
    ['closed while queued', 'agent_gone', GONE, t => { t.controller.setTurnOpen('s1', true); t.send(); t.controller.forget('s1') }, 'commandcode'],
    ['closed behind another write', 'agent_gone', GONE, async t => {
      t.hang(); t.controller.submit('s1', 'before it'); await pass(0); t.send(); t.controller.forget('s1') }],
    ['closed while its process was checked', 'agent_gone', GONE, async t => { t.send(); t.controller.forget('s1'); await pass(10) }, 'claude',
      { validateRuntime: () => new Promise(resolve => setTimeout(() => resolve(true), 10)) }],
    ['its process is gone', 'runtime_gone', NOT_RUNNING, async t => { t.send(); await pass(0) }, 'claude', { validateRuntime: async () => false }],
    ['its process ended while its reader started', 'runtime_gone', NOT_RUNNING, async t => { t.send(); await pass(10) }, 'claude', {
      validateRuntime: vi.fn<SessionInputDeps['validateRuntime']>().mockResolvedValueOnce(true).mockResolvedValue(false),
      engineStarting: () => new Promise(resolve => setTimeout(() => resolve(true), 10)) }],
    ['its box went unread too long', 'held', 'Not sent: Claude Code\'s prompt can\'t be read and may hold an earlier message. Restart Claude Code, then send again.',
      async t => { t.send(); await pass(0) }, 'claude', { inject: async () => terminalActionNotStarted(LEFT_UNREADABLE) }],
    ['a move that ends uncertain', 'held', 'This harness is held until the daemon restarts.', async t => { t.gate.hold('h1'); t.send(); await t.gate.refuse('h1') }],
    ['typed, its Enter not pressed', 'withheld', 'Not sent: Claude Code asked for permission first. Answer it, then press Enter in its terminal to send your message, or clear it there.',
      async t => { t.send(); await pass(0) }, 'claude', { inject: async () => terminalEnterWithheld('permission_open') }],
    ['the paste failed', 'paste_failed', 'The message could not be delivered to the agent.', async t => { t.send(); await pass(0) }, 'claude', { inject: async () => false }],
    ['its pane could never send it', 'not_submitted', NOT_ACCEPTED, async t => { t.send(); await pass(PANE_WAIT_MAX_MS + 1_000) }, 'openclaw',
      { inject: async () => terminalActionNotStarted('openclaw_not_ready') }],
    ['the queue is full', 'queue_full', 'This agent already has too many queued messages. Try again after the current operation finishes.', t => {
      t.controller.setTurnOpen('s1', true)
      for (let i = 0; i < 8; i++) t.controller.submit('s1', `before it ${i}`)
      t.send() }, 'commandcode'],
    ['it waited 5 minutes', 'queue_expired', 'A queued message expired before the agent became available.', async t => {
      t.controller.setTurnOpen('s1', true); t.send(); await pass(5 * 60_000 + 1); t.controller.onTurnEnded('s1') }, 'commandcode'],
    ['nothing on its screen says', 'ambiguous', NOT_CONFIRMED, async t => { t.send(); await pass(120_000) }, 'claude', { capture: async () => 'Sign in required' }],
    ['closed while it awaited its turn', 'ambiguous', undefined, async t => { t.send(); await pass(0); t.controller.forget('s1') }],
    ['its write threw', 'ambiguous', undefined, async t => { t.send(); await pass(0) }, 'claude', { inject: async () => { throw new Error('PRIVATE') } }],
  ])('each ending says its words once and lets its id go, unless it was sent: %s, %s', async (_how, outcome, words, drive, engine, over) => {
    const t = setup(engine, over)
    await drive(t)
    expect(t.said).toEqual([words === undefined ? [outcome] : [outcome, words]])
    expect(t.controller.take('s1', message().receipt) === null).toBe(outcome === 'started' || outcome === 'taken')
    t.controller.forget('s1')
    await pass(1_000)
    expect(t.said).toHaveLength(1)
  })

  // The app lets the refusal's line go once that question closes, so it hears that one is why (#6124).
  it.each<[MessageHold, boolean]>([['permission_open', true], ['question_open', true], ['resume_open', true], ['menu_open', false], ['trust_open', false], ['screen_unreadable', false]])(
    'refused at %s, once, it says whether an open question is why: %s', async (hold, asked) => {
      const t = setup('claude', { inject: async () => terminalActionNotStarted(hold) })
      t.send()
      await pass(PANE_WAIT_MAX_MS)
      expect(t.said).toEqual([['held', messageHoldText('claude', hold), ...(asked ? [true] : [])]])
      expect(t.controller.take('s1', message().receipt)).not.toBeNull()
      t.controller.forget('s1')
      expect(t.said).toHaveLength(1)
    })

  // As the daemon wires it (core/main.ts): a move that ends uncertain refuses its agent's input, and so what waits behind
  // its turn, which no later turn's end types.
  it('a move that ends uncertain refuses a message queued behind its turn, says so once and never types it', async () => {
    let refuse = (_agentId: string) => {}
    const gate = new MoveGate(undefined, (agentId) => refuse(agentId))
    const t = setup('commandcode', { moveGate: gate })
    refuse = (agentId) => t.controller.refuse(agentId)
    t.controller.setTurnOpen('s1', true)
    t.send()
    gate.hold('h1')
    await gate.refuse('h1')
    expect(t.said).toEqual([['held', 'This harness is held until the daemon restarts.']])
    t.controller.onTurnEnded('s1')
    await pass(60_000)
    expect(t.inject).not.toHaveBeenCalled()
    expect(t.said).toHaveLength(1)
    t.controller.forget('s1')
  })

  // Once typed, its words may be in the agent's prompt still, or with the agent. Told as refused, or as sent when nothing shows
  // it, the person would send it twice or lose it.
  describe('what the app hears of one that was typed, beside its count', () => {
    const still = (name: string) => `Your message still waits in ${name}'s prompt. Press Enter in its terminal to send it, or clear it there.`
    const maybe: SessionInputDeps['inject'] = async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' })
    /** One sent, then [drive]: its id is free again after each of these endings, and nothing more is said. */
    const ended = async (engine: Parameters<typeof session>[0], over: Partial<SessionInputDeps>, drive: (t: Run) => unknown = () => pass(60_000), content = 'hello') => {
      const t = setup(engine, over), { told, counted, receipt } = appMessage()
      t.controller.submit('s1', content, undefined, receipt)
      await pass(0)
      await drive(t)
      const said = { told: [...told], counted: [...counted], errors: t.onError.mock.calls.map(([, words]) => words) }
      expect(t.controller.take('s1', appMessage().receipt)).not.toBeNull()
      t.controller.forget('s1')
      await pass(1_000)
      expect({ told, counted }).toEqual({ told: said.told, counted: said.counted })
      return said
    }

    it.each<[string, Parameters<typeof session>[0], string]>([
      ['Claude Code', 'claude', claudeBox('hello')],
      ['Codex', 'codex', codexComposer('hello')],
      ['Antigravity', 'agy', agyBox('hello')],
      ['Cursor', 'cursor', '→ hello\n\nAuto'],
      ['Command Code', 'commandcode', '────\n❯ hello'],
    ])('never taken, and read to be in the box still, it waits there: %s', async (name, engine, pane) => {
      expect(await ended(engine, { capture: async () => pane })).toEqual({ told: [['in_prompt', still(name)]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] })
    })

    it.each<[string, Parameters<typeof session>[0], (string | null)?]>([
      ...(['opencode', 'kilo', 'pi', 'hermes', 'muse', 'amp', 'grok', 'copilot'] as const).map((engine): [string, typeof engine, string] => [engine, engine, claudeBox('hello')]),
      ['cursor, its pane not read', 'cursor', null],
      ['codex, with nothing to read its pane', 'codex'],
      ['commandcode, its words on screen and no box', 'commandcode', 'hello'],
    ])('never seen taken, and its box not read, it is not known: %s', async (_how, engine, pane) => {
      expect(await ended(engine, { capture: pane === undefined ? undefined : async () => pane }))
        .toEqual({ told: [['unknown', NOT_CONFIRMED]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] })
    })

    // Codex refuses most commands while a turn runs, and puts them back in its box (`'/review' is disabled while a task is in
    // progress`): told sent at its Enter, such a one was lost by the next restart with nothing said (#6398). It is read in its box
    // as one typed at rest is, and taken when Codex takes it, as some it runs at work.
    describe('a command typed into a running turn', () => {
      const working = engineScreen('codex', 'stop-words-in-box-working-0.180.0-80x24.txt')
      const refused = (command: string) => working.replace('my own words', command)
        .replace(/(\n[^\n]*Working)/, `\n\u001b[31m■ '${command.split(' ')[0]}' is disabled while a task is in progress.\u001b[0m\n$1`)
      const emptied = working.replace('my own words', '')
      /** What a message typed with its turn [open] is told, and when, in ms from its send, each ending came. */
      const busy = async (engine: Parameters<typeof session>[0], pane: string, content: string, open = true, over: Partial<SessionInputDeps> = {}, client?: string) => {
        const t = setup(engine, { capture: async () => pane, ...over }), { told, receipt } = appMessage(), at: number[] = []
        if (open) t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', content, undefined, receipt, client ? { client } : undefined)
        for (let ms = 0; ms < 60_000; ms += 100) {
          const before = told.length
          await pass(100)
          if (told.length > before) at.push(ms + 100)
        }
        t.controller.forget('s1')
        return { told: [...told], at }
      }

      it('put back in Codex\'s box, it waits there, never told sent', async () => {
        expect((await busy('codex', refused('/review this'), '/review this')).told).toEqual([['in_prompt', still('Codex')]])
      })

      it('taken by Codex at work, it is told sent no later than one typed at rest', async () => {
        const atWork = await busy('codex', emptied, '/status'), atRest = await busy('codex', engineScreen('codex', 'stop-idle-0.180.0-80x24.txt'), '/status', false)
        expect([atWork.told, atRest.told]).toEqual([[['sent']], [['sent']]])
        expect(atWork.at[0]).toBeLessThanOrEqual(atRest.at[0]!)
      })

      it('in a box that cannot be read, it is never told sent', async () => {
        expect((await busy('codex', visibleTerminal(refused('/review this')), '/review this')).told).not.toContainEqual(['sent'])
      })

      // Its turn ended as its box is read, our Enter runs it at rest: it went in, as one typed at rest.
      it('put back, its turn ending, it is told sent where the Enter pressed at rest takes it', async () => {
        let pane = refused('/review this'), ended = false
        // As the terminal does: asks whether it may, then writes.
        const sendKey: SessionInputDeps['sendKey'] = async (_id, key, may) => {
          if (may?.() === false) return false
          if (ended && key === 'Enter') pane = engineScreen('codex', 'stop-idle-0.180.0-80x24.txt')
          return true
        }
        const t = setup('codex', { capture: async () => pane, sendKey }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, receipt)
        await pass(500)
        t.controller.onTurnEnded('s1'); ended = true
        await pass(60_000)
        t.controller.forget('s1')
        expect(told).toEqual([['sent']])
      })

      // Its turn cut before its box was judged (a Restart, a Now, an Esc): the box that follows says nothing of it.
      it.each([[1_000, '/review this'], [2_000, '/review this'], [3_000, '/review this'], [1_000, '/compact'], [5_000, '/compact']] as const)(
        'its turn cut %i ms after (a Restart, a Now, an Esc), %s is never told sent', async (ms, command) => {
          let pane = command === '/compact' ? emptied.replace(/^(.*Working.*)$/m, "■ '/compact' is disabled while a task is in progress.\n$1") : refused(command)
          const t = setup('codex', { capture: async () => pane }), { told, receipt } = appMessage()
          t.controller.setTurnOpen('s1', true)
          t.controller.submit('s1', command, undefined, receipt)
          await pass(ms)
          pane = engineScreen('codex', 'stop-idle-0.180.0-80x24.txt')
          t.controller.onTurnEnded('s1', false, true)
          await pass(60_000)
          t.controller.forget('s1')
          expect(told).not.toContainEqual(['sent'])
        })

      // The person's next message typed before its box was judged says nothing of it either.
      it.each([500, 2_000, 5_000])('dropped by Codex, the next message typed %i ms after never tells it sent', async (ms) => {
        const dropped = emptied.replace(/^(.*Working.*)$/m, "■ '/compact' is disabled while a task is in progress.\n$1")
        // Each typed into a box read empty, the second with an id of its own.
        const typed: string[] = []
        const inject: SessionInputDeps['inject'] = async (_id, text, _how, _typing, puts) => { typed.push(text); puts?.emptied(); return true }
        const t = setup('codex', { capture: async () => dropped, inject }), first = appMessage(), next = appMessage('b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a46')
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/compact', undefined, first.receipt, { client: 'c1' })
        await pass(ms)
        t.controller.submit('s1', 'and then this', undefined, next.receipt, { client: 'c1' })
        await pass(60_000)
        t.controller.forget('s1')
        expect(typed).toEqual(['/compact', 'and then this'])
        expect(first.told).not.toContainEqual(['sent'])
      })

      // While its turn runs Harness only looks: an Enter there could answer an approval the turn opens meanwhile, and Codex
      // refuses the command again anyway.
      it('put back while its turn runs, no Enter is pressed for it until the turn ends', async () => {
        const enters: boolean[] = []
        let open = true
        const sendKey: SessionInputDeps['sendKey'] = async (_id, key, may) => { if (may?.() === false) return false; if (key === 'Enter') enters.push(open); return true }
        const t = setup('codex', { capture: async () => refused('/review this'), sendKey }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, receipt)
        await pass(60_000)
        t.controller.forget('s1'); open = false
        expect(enters.filter((atWork) => atWork)).toEqual([])
        expect(told).toEqual([['in_prompt', still('Codex')]])
      })

      // One Codex runs at work is told sent at its Enter, as any message typed into a turn (measured with 0.180.0, #6398).
      it.each(['/status', '/diff', '/model'])('%s, which Codex runs at work, is told sent at once', async (command) => {
        const { told, at } = await busy('codex', emptied, command)
        expect(told).toEqual([['sent']])
        expect(at[0]).toBeLessThanOrEqual(100)
      })

      // Some it refuses and drops from the box: gone, it was not sent.
      it('one Codex refuses at work and drops from its box is never told sent', async () => {
        const dropped = emptied.replace(/^(.*Working.*)$/m, "■ '/compact' is disabled while a task is in progress.\n$1")
        expect(dropped).toContain('/compact')
        expect((await busy('codex', dropped, '/compact')).told).not.toContainEqual(['sent'])
      })

      // A turn's approval or question met as its box is read says nothing of it: it may wait in the box under it.
      it.each([true, false])('an approval opening as its box is read never tells it sent (typed alone %s)', async (alone) => {
        let pane = refused('/review this')
        const inject: SessionInputDeps['inject'] = async (_id, _text, _how, _typing, puts) => { if (alone) puts?.emptied(); return true }
        const t = setup('codex', { capture: async () => pane, inject }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, receipt, alone ? { client: 'c1' } : undefined)
        await pass(1_000)
        pane = engineScreen('codex', 'approval-command-ordinary-0.180.0-80x24.txt')
        await pass(60_000)
        t.controller.forget('s1')
        expect(told).not.toContainEqual(['sent'])
      })

      // Its view in the box's place, as Codex 0.180.0 draws `/status` at work (80x24, through Harness): it went in, as at rest.
      const statusView = [
        '  >_ Session status                                                   v0.180.0  ',
        '                                                                                ',
        '   Overview   Configuration   Session                                           ',
        '                                                                                ',
        '  Model:               stub-model (reasoning none, summaries auto)              ',
        '  Token usage:         650 total  (600 input + 50 output)                       ',
        '  Context window:      [████████████████████] 100% left (1.05K used / 258K)     ',
        '  Limits:              not available for this account                           ',
        '                                                                                ',
        '                                                                                ',
        '  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close',
      ].join('\n')
      // A device's message after it is not one the person typed at work: at rest, its box gone, it went in as on main.
      it.each([false, true])('a device\'s command at rest after one put back at work (%s) is not told unconfirmed', async (putBack) => {
        let pane = refused('/review this'), boxGone = false
        const read: typeof inlineSubmission.read = async (...args) => boxGone
          ? { draft: false, composer: false, nativeDraft: 'unreadable' as const, box: 'unreadable' as const } : inlineSubmission.read(...args)
        const t = setup('codex', { capture: async () => pane, submission: { ...inlineSubmission, read } }), { receipt } = appMessage()
        if (putBack) {
          t.controller.setTurnOpen('s1', true)
          t.controller.submit('s1', '/review this', undefined, receipt)
          await pass(1_000)
          pane = engineScreen('codex', 'stop-idle-0.180.0-80x24.txt')
          t.controller.onTurnEnded('s1', false, true)
          await pass(60_000)
        }
        const before = t.onError.mock.calls.length
        pane = engineScreen('codex', 'stop-idle-0.180.0-80x24.txt')
        boxGone = true
        t.controller.submit('s1', '/status', 'delivery-1')
        await pass(60_000)
        t.controller.forget('s1')
        expect(t.onError.mock.calls.slice(before)).toEqual([])
      })

      it('a view it opens at work is told sent no later than at rest', async () => {
        const inject: SessionInputDeps['inject'] = async (_id, _text, _how, _typing, puts) => { puts?.emptied(); return true }
        const atWork = await busy('codex', statusView, '/status', true, { inject }, 'c1'), atRest = await busy('codex', statusView, '/status', false, { inject }, 'c1')
        expect([atWork.told, atRest.told]).toEqual([[['sent']], [['sent']]])
        expect(atWork.at[0]).toBeLessThanOrEqual(atRest.at[0]!)
      })

      // The turn it was typed into ends as its box is read: that end says nothing of it, which is still read in its box.
      it.each([500, 2_000, 3_500])('put back in Codex\'s box, it is never told sent where its turn ends %i ms after it', async (ms) => {
        const t = setup('codex', { capture: async () => refused('/review this') }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, receipt)
        await pass(ms)
        t.controller.onTurnEnded('s1')
        await pass(60_000)
        t.controller.forget('s1')
        expect(told).toEqual([['in_prompt', still('Codex')]])
      })

      // It is in no queue of that turn: the next message is never joined to it, nor does its typing tell it sent.
      it.each([500, 2_000, 20_000])('put back in Codex\'s box, it is not joined to a message sent %i ms after it', async (ms) => {
        // Typed only into a box the controller's verdict, its own words read there, lets it into; else not started, as the
        // terminal answers.
        const typed: string[] = []
        const inject: SessionInputDeps['inject'] = async (_id, text, _how, _typing, puts) => {
          if (puts && !await puts.verdict(async (words) => words === '/review this')) return terminalActionNotStarted('box_not_empty')
          typed.push(text)
          return true
        }
        // The second with an id of its own: one with the first's is dropped as its copy, never reaching the box.
        const t = setup('codex', { capture: async () => refused('/review this'), inject }), first = appMessage(), next = appMessage('b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a46')
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, first.receipt, { client: 'c1' })
        await pass(ms)
        t.controller.submit('s1', 'and then this', undefined, next.receipt, { client: 'c1' })
        await pass(60_000)
        t.controller.forget('s1')
        expect(first.told).toEqual([['in_prompt', still('Codex')]])
        expect(next.told).not.toContainEqual(['sent'])
        expect(typed).toEqual(['/review this'])
      })

      // A turn of other words that starts meanwhile is not its own: it never says the command was sent with it, typed alone or
      // behind one whose turn that is.
      it.each([['typed alone', false], ['typed behind another', true]] as const)(
        'a turn of other words starting as its box is read never tells it sent: %s', async (_how, behind) => {
          // Its box read empty as it went in: typed alone.
          const inject: SessionInputDeps['inject'] = async (_id, _text, _how, _typing, puts) => { puts?.emptied(); return true }
          const t = setup('codex', { capture: async () => refused('/review this'), inject }), { told, receipt } = appMessage()
          t.controller.setTurnOpen('s1', true)
          if (behind) t.controller.submit('s1', 'fix the login bug', undefined, appMessage().receipt, { client: 'c1' })
          t.controller.submit('s1', '/review this', undefined, receipt, { client: 'c1' })
          await pass(500)
          t.controller.onTurnStarted('s1', behind ? 'fix the login bug' : 'some other words')
          await pass(60_000)
          t.controller.forget('s1')
          expect(told).not.toContainEqual(['sent'])
        })

      // Its own turn ending first changes nothing: the command was typed into it.
      it.each([200, 900])('its turn ending before its box is read, a turn of other words %i ms after never tells it sent', async (after) => {
        const inject: SessionInputDeps['inject'] = async (_id, _text, _how, _typing, puts) => { puts?.emptied(); return true }
        const t = setup('codex', { capture: async () => refused('/review this'), inject }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/review this', undefined, receipt, { client: 'c1' })
        await pass(500)
        t.controller.onTurnEnded('s1')
        await pass(after)
        t.controller.onTurnStarted('s1', 'a follow-up queued before')
        await pass(60_000)
        t.controller.forget('s1')
        expect(told).not.toContainEqual(['sent'])
      })

      // In another conversation since (`/new`), it went in: told sent at once, as before.
      it('its agent in another conversation since, it is told sent at once', async () => {
        const t = setup('codex', { capture: async () => emptied }), { told, receipt } = appMessage()
        t.controller.setTurnOpen('s1', true)
        t.controller.submit('s1', '/new', undefined, receipt)
        await pass(500)
        t.controller.rebound('s1')
        await pass(100)
        expect(told).toEqual([['sent']])
        t.controller.forget('s1')
      })

      // A command of Codex's custom prompts reads as one too.
      it('a custom prompt\'s command put back in Codex\'s box waits there', async () => {
        expect((await busy('codex', refused('/prompts:draft notes'), '/prompts:draft notes')).told).toEqual([['in_prompt', still('Codex')]])
      })

      // No box drawn at all, a view of Codex's own over it as the turn runs: nothing says the command went in.
      it('with no box drawn as its turn runs, it is never told sent', async () => {
        const read = async () => ({ draft: false, composer: false, nativeDraft: 'unreadable' as const, box: 'unreadable' as const })
        expect((await busy('codex', working, '/review this', true, { submission: { ...inlineSubmission, read } })).told).not.toContainEqual(['sent'])
      })

      // A teammate's by `harness send` is the same: answered as one typed at rest, never as typed into that turn (taken).
      it('sent by harness send and put back in Codex\'s box, its delivery is answered as one typed at rest', async () => {
        vi.useFakeTimers()
        const ends: unknown[] = []
        const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
          getSession: id => ['s1', 'h1'].includes(id) ? session('codex') : undefined, validateRuntime: async () => true, beforeTeamWrite: async () => null,
          inject: async () => true, sendKey: async () => true, onError: vi.fn(), capture: async () => refused('/review this'),
          onDelivery: ({ state, reason: why }) => { if (state !== 'queued') ends.push(why ? `${state} ${why}` : state) } }))
        controller.setTurnOpen('h1', true)
        controller.submit('h1', '/review this', 'team:msg:1')
        await pass(60_000)
        controller.forget('h1')
        expect(ends).toEqual(['delivered', 'unknown dispatch_ambiguous'])
      })

      // Claude Code queues a command typed into its turn as it does any message: told sent as before.
      it('typed into Claude Code\'s turn, it is told sent as before', async () => {
        expect((await busy('claude', claudeBox(''), '/compact')).told).toEqual([['sent']])
      })
    })

    describe('its box under a list of suggestions', () => {
      const slash = (draft: string) => `  /model     choose what model\n\u001b[1;7m› /memories  configure memory\u001b[0m\n${codexComposer(draft)}`
      const files = `  src/lib\n  enter/tab insert · esc close · ↑/↓ select · ←/→ filter\n${codexComposer('look at @src')}`
      const claude = claudeBox('/model').replace('  ? for shortcuts', '  /model   Set the AI model for Claude Code')
      const agy = `${agyBox('/model')}\n> /model              Set a model\n\n  ↑/↓ Navigate · enter Select · tab Complete\nesc to cancel`

      it.each<[string, Parameters<typeof session>[0], string, string]>([
        ['Codex', 'codex', '/model', slash('/model')],
        ['Codex', 'codex', 'look at @src', files],
        ['Claude Code', 'claude', '/model', claude],
        ['Antigravity', 'agy', '/model', agy],
      ])('still holds it, so it waits there, and it is counted as before: %s, %s, %s', async (name, engine, content, pane) => {
        expect(await ended(engine, { capture: async () => pane }, undefined, content))
          .toEqual({ told: [['in_prompt', still(name)]], counted: ['ambiguous'], errors: [NOT_CONFIRMED] })
      })

      it.each<[string, Parameters<typeof session>[0], Partial<SessionInputDeps>]>([
        // The person began a command of their own, and the list under it names the one that was taken.
        ['only the list names it', 'claude', { capture: async () => claude.replace('❯ /model', '❯ /') }],
        ['nothing answers what it holds', 'codex', { capture: async () => slash('/model'), submission: { ...inlineSubmission, read: async () => null } }],
        ['its paste only may have gone in', 'codex', { capture: async () => slash('/model'), inject: maybe }],
      ])('it is not known: %s', async (_why, engine, over) => {
        expect(await ended(engine, over, undefined, '/model')).toEqual({ told: [['unknown', NOT_CONFIRMED]], counted: ['ambiguous'], errors: [NOT_CONFIRMED] })
      })

      it.each<[string, (t: Run) => unknown, string]>([
        ['its turn began', t => t.controller.onTurnStarted('s1', 'look at @src'), 'started'],
        ['the same words were sent again', () => {}, 'taken'],
      ])('says nothing more of it, nor of the next, once %s while it is read', async (_what, meanwhile, outcome) => {
        let answer = () => {}
        const read = vi.fn<typeof inlineSubmission.read>((...asked) => new Promise(resolve => { answer = () => resolve(inlineSubmission.read(...asked)) }))
        const t = setup('codex', { capture: async () => files, submission: { ...inlineSubmission, read } }), first = appMessage(), next = appMessage('b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a46')
        t.controller.submit('s1', 'look at @src', undefined, first.receipt)
        await pass(10_000)
        expect(read).toHaveBeenCalledTimes(1)
        await meanwhile(t)
        t.controller.submit('s1', 'look at @src', undefined, next.receipt)
        await pass(0)
        answer()
        await pass(0)
        expect(first).toMatchObject({ told: [['sent']], counted: [outcome] })
        expect(next.told).toEqual(outcome === 'started' ? [['sent']] : [])
        expect(t.onError).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })
    })

    it('its process ended after the paste: it is not known', async () => {
      const validateRuntime = vi.fn<SessionInputDeps['validateRuntime']>().mockResolvedValueOnce(true).mockResolvedValue(false)
      expect(await ended('claude', { validateRuntime, capture: async () => claudeBox('hello') }))
        .toEqual({ told: [['unknown', NOT_CONFIRMED]], counted: ['runtime_gone'], errors: [NOT_RUNNING] })
    })

    const permission = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'permission-claude.txt'), 'utf8')
    it.each<[string, Parameters<typeof session>[0], (t: Run) => unknown, string?]>([
      ['the running turn ended', 'claude', t => { t.controller.setTurnOpen('s1', true); t.controller.onTurnEnded('s1') }],
      ['the next message was typed', 'claude', t => { t.controller.submit('s1', 'next'); return pass(0) }],
      ['a delivery was typed', 'claude', t => { t.controller.submit('s1', 'next', 'd1'); return pass(0) }],
      ['a permission is open', 'claude', () => pass(5_000), permission],
      ['Command Code works', 'commandcode', () => pass(7_000), '❯ hello\n✧ Sculpting…  esc to interrupt • 59s\n────\n❯ Ask your question...'],
      ['the first task is confirmed', 'openclaw', t => { t.controller.expectFirstTask('s1'); t.controller.firstTaskConfirmed('s1') }],
    ])('a paste that only may have gone in is not known where any other was taken: %s', async (_how, engine, drive, pane = claudeBox('')) => {
      expect(await ended(engine, { inject: maybe, capture: async () => pane }, drive)).toEqual({ told: [['unknown', NOT_CONFIRMED]], counted: ['taken'], errors: [] })
    })

    const engineScreen = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')

    /** [content] sent with [pane] on screen: all it was told a minute on, its id kept if it was sent. */
    const typed = async (engine: Parameters<typeof session>[0], pane: string, content: string, over: Partial<SessionInputDeps> = {}) => {
      const t = setup(engine, { capture: async () => pane, ...over }), { told, counted, receipt } = appMessage()
      t.controller.submit('s1', content, undefined, receipt)
      await pass(60_000)
      t.controller.forget('s1')
      return { told, counted, errors: t.onError.mock.calls.map(([, words]) => words) }
    }

    // Codex shows a new thread's title, its first prompt, under its empty box (#6110): read as still in the box, a message
    // Codex took got Enters on its empty box and was told refused.
    it('a Codex message taken, its box empty and its words only in the footer\'s title, gets no Enter and is told sent', async () => {
      const sendKey = vi.fn(async () => true)
      expect(await typed('codex', engineScreen('codex', 'stop-idle-0.180.0-80x24.txt'), 'hello', { sendKey }))
        .toEqual({ told: [['sent']], counted: ['taken'], errors: [] })
      expect(sendKey).not.toHaveBeenCalled()
    })

    // Only a box its engine read holding the words can say they wait there: with none found the whole pane was read.
    it.each(['codex', 'claude'] as const)('never taken, read as a draft but with no box found, it is not said to wait there: %s', async (engine) => {
      const read = async () => ({ draft: true, composer: true, nativeDraft: 'pending' as const, box: 'unreadable' as const })
      const pane = engine === 'codex' ? codexComposer('hello') : claudeBox('hello')
      expect(await ended(engine, { capture: async () => pane, submission: { ...inlineSubmission, read } }))
        .toEqual({ told: [['unknown', NOT_CONFIRMED]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] })
    })

    // A box that cannot be read is not an empty one: a message on such a screen ends as it did before the box's own rows were
    // read alone, never told sent nor counted taken where it was not. Shapes no capture was taken of are made from real ones
    // (testing/paneShapes.ts).
    const idle = engineScreen('codex', 'stop-idle-0.180.0-80x24.txt')
    const unsure = { told: [['unknown', NOT_CONFIRMED]], counted: ['ambiguous'], errors: [NOT_CONFIRMED] }
    const taken = { told: [['sent']], counted: ['taken'], errors: [] }
    it.each<[string, Parameters<typeof session>[0], string, string, { told: string[][], counted: string[], errors: string[] }]>([
      ['unreadable, its capture without colours', 'codex', visibleTerminal(idle), 'hello', unsure],
      // The sent message's own row is read as the box.
      ['scrolled away by 4 rows', 'codex', scrolledBack(idle, 4), 'hello', { told: [['in_prompt', still('Codex')]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] }],
      ['scrolled away by 4 rows', 'claude', scrolledBack(engineScreen('claude', 'renamed-session-2.1.317-120.txt'), 4), '/rename my-renamed-buddy', { told: [['sent']], counted: ['ambiguous'], errors: [] }],
      // Its rule and footer off screen, the box is read to its first blank row, a part of the message: never taken for sent.
      ['scrolled away by 2 rows, a draft in paragraphs', 'codex', scrolledBack(engineScreen('codex', 'codex-0.178.0-draft-paragraphs-100x30.txt'), 2),
        'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.',
        { told: [['in_prompt', still('Codex')]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] }],
      // A permission on screen took the message, as before.
      ['covered by a permission', 'codex', engineScreen('codex', 'stop-approval-0.180.0-80x24.txt'), 'DO:exec_command', taken],
      ['covered by a permission', 'claude', permission, 'Run this exact command with Bash, nothing else: curl -s https://api.coingecko.com/api/v3/simple/price?ids=bitcoin', taken],
    ])('a box that cannot be read is not an empty one: %s, %s', async (_how, engine, pane, content, before) => {
      expect(await typed(engine, pane, content)).toEqual(before)
    })

    // A narrow pane reaches the reader as its app drew it, 40 columns wide (capture-pane -J joins wrapped rows): its box is
    // read whole, so a message ends as on a wide pane.
    const waits = (name: string) => ({ told: [['in_prompt', still(name)]], counted: ['not_submitted'], errors: [NOT_ACCEPTED] })
    it.each<['codex' | 'claude', string, string, { told: string[][], counted: string[], errors: string[] }]>([
      ['codex', 'codex-0.180.0-titled-40x24.txt', 'hello', taken],
      ['codex', 'codex-0.177.4-titled-40x24.txt', 'hello', taken],
      ['claude', 'renamed-session-2.1.358-40x24.txt', 'auto mode on', taken],
      ['codex', 'codex-0.180.0-draft-40x24.txt', 'fix the login bug', waits('Codex')],
      ['claude', 'multiline-draft-2.1.358-40x24.txt', 'please look at the deploy script\nand then run every test', waits('Claude Code')],
    ])('a narrow pane is read as a wide one: %s %s', async (engine, name, content, outcome) => {
      expect(await typed(engine, engineScreen(engine, name), content)).toEqual(outcome)
    })
  })

  it('an agent closed while its message is being typed says one outcome, and its id is free', async () => {
    const t = setup()
    t.hang()
    t.send()
    await pass(0)
    t.controller.forget('s1')
    // The write outlives the agent's input: what it typed is not known yet, and a second copy could still be typed twice.
    expect(t.said).toEqual([])
    expect(t.controller.take('s1', message().receipt)).toBeNull()
    t.land()
    await pass(0)
    expect(t.said).toEqual([['ambiguous', GONE]])
    expect(t.controller.take('s1', message().receipt)).not.toBeNull()
  })

  describe('a check after the paste that throws', () => {
    // The run itself fails on a rejection nothing handles.
    const checked = (engine?: Parameters<typeof session>[0]) => {
      let fail = () => {}
      const capture = vi.fn(() => new Promise<string>((_, reject) => { fail = () => reject(new Error('PRIVATE')) }))
      return { ...setup(engine, { capture }), capture, fail: () => { fail(); return pass(0) } }
    }

    it('ends the message as not known', async () => {
      const t = checked()
      t.send()
      await pass(10_000)
      await t.fail()
      expect(t.said).toEqual([['ambiguous', NOT_CONFIRMED]])
      expect(t.onError.mock.calls).toEqual([['s1', NOT_CONFIRMED]])
      expect(t.controller.awaitingConfirmation('s1')).toBe(false)
      t.controller.forget('s1')
    })

    it('does not end one whose turn opened meanwhile', async () => {
      const t = checked()
      t.send()
      await pass(10_000)
      expect(t.capture).toHaveBeenCalledTimes(1)
      t.controller.setTurnOpen('s1', true)
      await t.fail()
      expect(t.said).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.onTurnEnded('s1')
      expect(t.said).toEqual([['taken']])
      t.controller.forget('s1')
    })

    it('does not end the same words sent again and typed meanwhile', async () => {
      const t = checked(), again = message('m2')
      t.send()
      await pass(10_000)
      t.controller.submit('s1', 'hello', undefined, again.receipt)
      await pass(0)
      await t.fail()
      expect(t.said).toEqual([['taken']])
      expect(again.said).toEqual([])
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.onTurnStarted('s1', 'hello')
      expect(again.said).toEqual([['started']])
      t.controller.forget('s1')
    })

    it('does not give up a first task, which only its turn or the binding pass ends', async () => {
      const t = checked('openclaw')
      expect(t.controller.adoptTypedFirstTask('s1', 'Say hello')).toBe(true)
      await pass(10_000)
      expect(t.capture).toHaveBeenCalledTimes(1)
      await t.fail()
      expect(t.onError).not.toHaveBeenCalled()
      expect(t.controller.awaitingConfirmation('s1')).toBe(true)
      t.controller.forget('s1')
    })
  })

  describe('why a message waits is said once per reason, and never after its ending', () => {
    it('typed, its Enter waiting', async () => {
      const look = vi.fn<() => Promise<LeftEnd>>(async () => ({ end: 'waits', reason: LEFT_IN_BOX }))
      const t = setup('claude', { left: { look, touch: () => {}, has: () => true, keep: vi.fn(), stop: vi.fn(), back: vi.fn(), holds: async () => null, going: () => () => true, turnStarted: async () => {}, stopped: () => false,
        entered: () => false, forget: vi.fn() } })
      t.inject.mockResolvedValueOnce(terminalEnterWithheld('permission_open'))
      t.send()
      await pass(PANE_WAIT_MAX_MS + 2_000)
      const waited = [
        ['waits', 'Claude Code asked for permission just as your message was typed. Answer it, and your message is sent.'],
        ['waits', 'Your message still waits in Claude Code\'s prompt. Finish what\'s on its screen in its terminal, then press Enter there to send it, or clear it.'],
      ]
      expect(t.said).toEqual(waited)
      look.mockResolvedValueOnce({ end: 'sent', result: { state: 'succeeded', dispatch: 'executed' } })
      t.controller.acquireControl('s1')!()
      await pass(0)
      t.controller.onTurnStarted('s1', 'hello')
      await pass(PANE_WAIT_MAX_MS)
      expect(t.said).toEqual([...waited, ['started']])
      t.controller.forget('s1')
    })

    it('a copy of one that waits hears why, once', async () => {
      const t = setup(), again = message()
      t.inject.mockResolvedValue(terminalActionNotStarted(LEFT_UNSURE))
      t.send()
      await pass(5_000)
      const waits = [['waits', 'Your message waits: Claude Code\'s prompt still holds an earlier one. Press Enter in its terminal to send that one, or clear it there.']]
      expect(t.said).toEqual(waits)
      t.controller.submit('s1', 'hello', undefined, again.receipt)
      await pass(5_000)
      expect(again.said).toEqual(waits)
      expect(t.said).toEqual(waits)
      t.controller.forget('s1')
    })

    it('behind words left in the box', async () => {
      const t = setup()
      // Behind them, then only the pane's lease in the way, then behind them again: the same reason.
      t.inject.mockResolvedValueOnce(terminalActionNotStarted(LEFT_UNSURE)).mockResolvedValueOnce(terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
        .mockResolvedValueOnce(terminalActionNotStarted(LEFT_UNSURE))
      t.send()
      await pass(5_000)
      expect(t.onError).toHaveBeenCalledTimes(1)
      t.controller.onTurnStarted('s1', 'hello')
      expect(t.said).toEqual([
        ['waits', 'Your message waits: Claude Code\'s prompt still holds an earlier one. Press Enter in its terminal to send that one, or clear it there.'],
        ['started'],
      ])
      t.controller.forget('s1')
    })
  })

  describe('typed while a turn runs', () => {
    it.each(['claude', 'codex'] as const)('it took at once and is counted when that turn ends (%s)', async engine => {
      const t = setup(engine)
      t.controller.setTurnOpen('s1', true)
      t.send()
      await pass(0)
      expect(t.said).toEqual([['sent']])
      t.controller.onTurnEnded('s1')
      expect(t.said).toEqual([['sent'], ['taken']])
      t.controller.forget('s1')
    })

    it('it took, and is counted as cancelled when the person stops that turn', async () => {
      const t = setup()
      t.controller.setTurnOpen('s1', true)
      t.send()
      await pass(0)
      await stop(t)
      expect(t.said).toEqual([['sent'], ['cancelled']])
      t.controller.forget('s1')
    })

    it.each<[string, Parameters<typeof session>[0], Partial<SessionInputDeps>]>([
      ['by an engine that takes none then', 'cursor', {}],
      ['by a paste that only may have gone in', 'claude', { inject: async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' }) }],
    ])('it is not taken at once %s', async (_how, engine, over) => {
      const t = setup(engine, over)
      if (engine === 'cursor') t.hang()
      else t.controller.setTurnOpen('s1', true)
      t.send()
      await pass(0)
      t.controller.setTurnOpen('s1', true)
      t.land()
      await pass(0)
      expect(t.said).toEqual([])
      t.controller.onTurnEnded('s1')
      expect(t.said).not.toContainEqual(['sent'])
      expect(t.said.at(-1)).toEqual(['taken'])
      t.controller.forget('s1')
    })
  })

  // A message's write goes on past its Enter, for the key its engine may name then (#6050): its turn or a Stop can come first.
  describe('what comes while it is still being written', () => {
    const other = 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a46'
    /** One sent: [during] its write, something happens. */
    const write = async (t: Run, during: () => unknown = () => {}, content = 'hello', id?: string) => {
      const app = appMessage(id)
      t.inject.mockImplementationOnce(async () => { await during(); setTimeout(() => t.controller.promptTaken('h1')); return true })
      t.controller.submit('s1', content, undefined, app.receipt)
      await pass(0)
      return app
    }

    it.each(['claude', 'codex', 'agy'] as const)('its own turn: it is sent, once, and nothing awaits it (%s)', async engine => {
      const t = setup(engine), app = await write(t, () => t.controller.onTurnStarted('s1', 'hello'))
      expect(app).toMatchObject({ told: [['sent']], counted: ['started'] })
      expect(t.controller.awaitingConfirmation('s1')).toBe(false)
      await pass(60_000)
      t.controller.onTurnEnded('s1')
      const copy = await write(t)
      await pass(60_000)
      expect(app).toMatchObject({ told: [['sent']], counted: ['started'] })
      expect(copy).toMatchObject({ told: [['sent']], counted: [] })
      expect(t.inject).toHaveBeenCalledTimes(1)
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    it('its own turn lets go those typed ahead: their words begun again say nothing of a later message', async () => {
      const t = setup()
      const ahead = await write(t, undefined, '/cost', other)
      await pass(19_000)
      expect(ahead.counted).toEqual(['taken'])
      await write(t, () => t.controller.onTurnStarted('s1', 'hello'))
      t.controller.setTurnOpen('s1', false)
      const later = await write(t, undefined, 'three', 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a47')
      t.controller.onTurnStarted('s1', '/cost')
      await pass(0)
      expect(later).toMatchObject({ told: [['unknown']], counted: ['prompt_mismatch'] })
      t.controller.forget('s1')
    })

    it.each([['awaits it still', 0, 'started'], ['was taken before', 19_000, 'taken']])('the turn of the one ahead, which %s: it is sent, as that turn\'s follow-up', async (_how, ms, count) => {
      const t = setup(), ahead = await write(t, undefined, 'first', other)
      await pass(ms)
      const app = await write(t, () => t.controller.onTurnStarted('s1', 'first'))
      expect(ahead).toMatchObject({ told: [['sent']], counted: [count] })
      expect(app).toMatchObject({ told: [['sent']], counted: [] })
      t.controller.onTurnEnded('s1')
      expect(app).toMatchObject({ told: [['sent']], counted: ['taken'] })
      t.controller.forget('s1')
    })

    it.each([['an idle agent', false], ['its running turn', true]])('a Stop, as it is typed into %s: it is cancelled, as the one ahead is, and never sent', async (_where, open) => {
      const sendKey = vi.fn(async () => true)
      const t = setup('agy', { sendKey, capture: async () => open && !sendKey.mock.calls.length ? agyScreen('working-draft-1.6.3-80x24') : agyBox('hello') })
      const ahead = await write(t, undefined, 'first', other)
      if (open) t.controller.onTurnStarted('s1', 'first')
      const app = await write(t, () => t.controller.cancelConfirmed('s1'))
      await pass(120_000)
      expect(ahead).toMatchObject(open ? { told: [['sent']], counted: ['started'] } : { told: [['cancelled']], counted: ['cancelled'] })
      expect(app).toMatchObject({ told: [['cancelled']], counted: ['cancelled'] })
      expect(sendKey.mock.calls).toEqual(open ? [['h1', 'Escape', expect.any(Function), true]] : [])
      expect(t.onError).not.toHaveBeenCalled()
      t.controller.forget('s1')
    })

    // Its record of a message it reads ends the turn read so far and begins the next, in one batch.
    describe('agy reads one inside the turn it was typed into', () => {
      const reads = (t: Run, prompt: string) => { t.controller.onTurnEnded('s1'); t.controller.onTurnStarted('s1', prompt) }
      const atWork = () => { const t = setup('agy', { capture: async () => agyBox('') }); t.controller.setTurnOpen('s1', true); return t }

      it('each is said to be sent as it is typed, and its own turn says nothing more', async () => {
        const t = atWork(), one = await write(t, undefined, 'one'), two = await write(t, undefined, 'two', other)
        for (const { told } of [one, two]) expect(told).toEqual([['sent']])
        reads(t, 'one')
        await pass(60_000)
        reads(t, 'two')
        await pass(60_000)
        for (const app of [one, two]) expect(app).toMatchObject({ told: [['sent']], counted: ['taken'] })
        expect(t.onError).not.toHaveBeenCalled()
        t.controller.forget('s1')
      })

      it('typed before the turn of the one ahead is seen, that turn says it is sent, and its own nothing more', async () => {
        const t = atWork()
        t.controller.setTurnOpen('s1', false)
        const one = await write(t, undefined, 'one'), two = await write(t, undefined, 'two', other)
        expect(two.told).toEqual([])
        t.controller.onTurnStarted('s1', 'one')
        expect(two).toMatchObject({ told: [['sent']], counted: ['prompt_mismatch'] })
        reads(t, 'two')
        await pass(60_000)
        expect(one).toMatchObject({ told: [['sent']], counted: ['taken'] })
        expect(two).toMatchObject({ told: [['sent']], counted: ['prompt_mismatch'] })
        t.controller.forget('s1')
      })

      it('the one ahead is read as it is written: that is not its own turn', async () => {
        const t = atWork(), one = await write(t, undefined, 'one'), two = await write(t, () => reads(t, 'one'), 'two', other)
        expect(one).toMatchObject({ told: [['sent']], counted: ['taken'] })
        expect(two).toMatchObject({ told: [['sent']], counted: [] })
        reads(t, 'two')
        expect(two).toMatchObject({ told: [['sent']], counted: ['taken'] })
        t.controller.forget('s1')
      })

      it('it is read as it is written: it is sent, once', async () => {
        const t = atWork(), app = await write(t, () => reads(t, 'hello'))
        await pass(60_000)
        t.controller.onTurnEnded('s1')
        expect(app).toMatchObject({ told: [['sent']], counted: ['started'] })
        t.controller.forget('s1')
      })
    })
  })

  // The turn that starts is the first one's: the engine holds the others as its follow-ups, and none has a turn of its own yet.
  describe('typed before the turn of the one ahead is seen', () => {
    const pasted = (text: string) => `<pasted_content id="1c18">\n${text}\n</pasted_content id="1c18">`
    /** `words`, sent one after another, each typed before the next. */
    const sendAll = async (t: Run, words: string[], id = 'q') => {
      const sent = words.map((_, at) => message(`${id}${at}`))
      for (const [at, { receipt }] of sent.entries()) {
        t.controller.submit('s1', words[at]!, undefined, receipt)
        await pass(0)
      }
      return sent.map(({ said }) => said)
    }

    it.each<[string, Parameters<typeof session>[0], string[], string, Partial<SessionInputDeps>?]>([
      ['two', 'claude', ['one', 'two'], 'one'],
      ['two, the engine\'s reader not answering', 'claude', ['one', 'two'], 'one', { submission: { ...inlineSubmission, echo: async () => null } }],
      ['two, on Codex', 'codex', ['one', 'two'], 'one'],
      ['two, the first inside Claude Code\'s marks around a paste', 'claude', ['one', 'two'], pasted('one')],
      ['three', 'claude', ['one', 'two', 'three'], 'one'],
    ])('each is sent, once, and counted as before: %s', async (_how, engine, words, prompt, over) => {
      const t = setup(engine, over), said = await sendAll(t, words)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(said).toEqual([...words.slice(1).map(() => [['taken']]), [['sent'], ['prompt_mismatch']]])
      t.controller.forget('s1')
    })

    const permission = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'permission-claude.txt'), 'utf8')
    /** Each was taken, its turn not seen yet: its words left the box, or a permission stands over it. */
    const taken = async (pane = claudeBox(''), words = ['one']) => {
      const t = setup('claude', { capture: async () => pane }), said = await sendAll(t, words)
      await pass(19_000)
      expect(said).toEqual(words.map(() => [['taken']]))
      return t
    }

    it.each([['its words left the box', undefined], ['a permission is open', permission]])('one typed after the first was taken is sent, once: %s', async (_how, pane) => {
      const t = await taken(pane), later = message('later')
      t.controller.submit('s1', 'two', undefined, later.receipt)
      await pass(0)
      t.controller.onTurnStarted('s1', 'one')
      await pass(0)
      expect(later.said).toEqual([['sent'], ['prompt_mismatch']])
      t.controller.forget('s1')
    })

    // `/cost` starts no turn, so nothing lets it go before the next two are typed.
    it.each([
      ['the second', 'two', ['sent']],
      ['the second, inside Claude Code\'s marks around a paste', pasted('two'), ['sent']],
      ['the first, late', '/cost', ['sent']],
      ['someone else\'s words', 'something else', undefined],
    ])('typed right behind another, after one whose turn was never seen, the last is told by the turn of %s', async (_whose, prompt, sent) => {
      const t = await taken(undefined, ['/cost']), [, last] = await sendAll(t, ['two', 'three'], 'then')
      expect(t.inject).toHaveBeenCalledTimes(3)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(last).toEqual([...(sent ? [sent] : []), ['prompt_mismatch']])
      t.controller.forget('s1')
    })

    it.each([['the first of them', 'ask 1', true], ['one typed before those', 'ask 0', false]])('the last 16 typed ahead are kept, the oldest going first: %s', async (_which, prompt, sent) => {
      const t = setup(), said = await sendAll(t, Array.from({ length: 18 }, (_, at) => `ask ${at}`))
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(said.at(-1)).toEqual([...(sent ? [['sent']] : []), ['prompt_mismatch']])
      t.controller.forget('s1')
    })

    it.each<[string, (t: Run) => unknown]>([
      ['a turn of theirs began', t => t.controller.onTurnStarted('s1', 'one')],
      ['a turn ended', t => t.controller.onTurnEnded('s1')],
      ['the person stopped the agent', stop],
      // No turn may ever come to let them go: `/cost` starts none.
      ['5 minutes passed', () => pass(5 * 60_000)],
    ])('those taken are let go once %s: their words begun again say nothing of a later message', async (_when, drive) => {
      for (const prompt of ['one', 'two']) {
        const t = await taken(undefined, ['one', 'two']), later = message('later')
        await drive(t)
        t.controller.setTurnOpen('s1', false)
        await pass(1_000)
        t.controller.submit('s1', 'three', undefined, later.receipt)
        await pass(0)
        t.controller.onTurnStarted('s1', prompt)
        await pass(0)
        expect(later.said).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      }
    })

    // Its write read the box empty right before the paste: whatever turn begins first, the message went in alone.
    describe('typed into a box read empty', () => {
      const emptied: Partial<SessionInputDeps> = { inject: async (_id, _text, _holds, _typing, box) => { box?.emptied(); return true } }
      const drafted: Partial<SessionInputDeps> = { inject: async (_id, _text, _holds, _typing, box) => { await box?.verdict(async () => true); return true } }
      /** Read empty by a try that typed nothing, and not by the one that did. */
      const unread = (): Partial<SessionInputDeps> => {
        let tries = 0
        return { inject: async (_id, _text, _holds, _typing, box) => {
          if (tries++) return true
          box?.emptied()
          return { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }
        } }
      }
      const sendMarked = async (t: Run, words: string[], id = 'q') => {
        const sent = words.map((_, at) => message(`${id}${at}`))
        for (const [at, { receipt }] of sent.entries()) {
          t.controller.submit('s1', words[at]!, undefined, receipt, { client: 'local' })
          await pass(0)
        }
        return sent.map(({ said }) => said)
      }

      it.each<[string, string[], string]>([
        ['the draft it waited behind', [], 'fix the login page'],
        ['the one before it, past the end of the turn it was typed into', ['one', 'two'], 'two'],
        ['that one, inside Claude Code\'s marks around a paste', ['one', 'two'], pasted('two')],
        ['two before it, joined', ['one', 'two', 'three'], 'two\nthree'],
      ])('it is sent, once, at a turn of %s, whose start is told of late', async (_whose, before, prompt) => {
        const t = setup('claude', emptied)
        if (before.length) {
          await sendMarked(t, before)
          t.controller.onTurnStarted('s1', 'one')
          await pass(0)
          t.controller.onTurnEnded('s1')
        }
        const [last] = await sendMarked(t, ['last'], 'last')
        t.controller.onTurnStarted('s1', prompt)
        await pass(0)
        expect(last).toEqual([['sent'], ['prompt_mismatch']])
        t.controller.onTurnEnded('s1')
        t.controller.onTurnStarted('s1', 'last')
        await pass(60_000)
        expect(last).toHaveLength(2)
        t.controller.forget('s1')
      })

      // Read in its box still, its Enter is pressed again: a turn of other words says nothing of where it is.
      it.each<[string, SessionInputDeps['sendKey']]>([
        ['taken for pressed', async () => true],
        ['perhaps not in', async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' })],
      ])('it is not known once its box was read to hold it, its second Enter %s', async (_how, sendKey) => {
        const keys = vi.fn(sendKey), t = setup('claude', { ...emptied, capture: async () => claudeBox('last'), sendKey: keys })
        const [last] = await sendMarked(t, ['last'], 'last')
        for (let at = 0; at < 100 && !keys.mock.calls.length; at++) await pass(100)
        expect(keys.mock.calls.map(([, key]) => key)).toEqual(['Enter'])
        await pass(0)
        t.controller.onTurnStarted('s1', 'fix the login page')
        await pass(0)
        expect(last).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })

      it('nor when it was read there once, and the look right before that Enter could not be read', async () => {
        const looks = vi.fn(async (): Promise<string | null> => looks.mock.calls.length > 1 ? null : claudeBox('last')), keys = vi.fn(async () => true)
        const t = setup('claude', { ...emptied, capture: looks, sendKey: keys }), [last] = await sendMarked(t, ['last'], 'last')
        looks.mockClear()
        for (let at = 0; at < 100 && looks.mock.calls.length < 2; at++) await pass(100)
        expect([looks.mock.calls.length, keys.mock.calls.length]).toEqual([2, 0])
        t.controller.onTurnStarted('s1', 'fix the login page')
        await pass(0)
        expect(last).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })

      it.each<[string, Parameters<typeof session>[0], Partial<SessionInputDeps>]>([
        ['on an engine that takes none while a turn runs', 'commandcode', emptied],
        ['when its paste only may have gone in', 'claude', { inject: async (_id, _text, _holds, _typing, box) => { box?.emptied(); return { state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' } } }],
        ['when the box was not read', 'claude', {}],
        ['when the box held the app\'s own words', 'claude', drafted],
        ['when the try that typed it read no box', 'claude', unread()],
      ])('it is not known there %s', async (_why, engine, over) => {
        const t = setup(engine, over), [last] = await sendMarked(t, ['last'], 'last')
        await pass(1_000)
        t.controller.onTurnStarted('s1', 'fix the login page')
        await pass(0)
        expect(last).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })
    })

    // A key of theirs may have emptied the box before the Enter: without a turn of its own, no message is told sent.
    describe('a key of the person\'s while it is typed', () => {
      const unsure = [['unknown', NOT_CONFIRMED], ['taken']]
      const typedOver = async (drive: (t: Run) => unknown = () => {}, { pane = claudeBox(''), at = 'within', engine = 'claude', text = 'last', nth = 1 }: { pane?: string; at?: 'before' | 'read' | 'within' | 'after'; engine?: 'claude' | 'codex'; text?: string; nth?: number } = {}) => {
        let write = 0
        const t = setup(engine, { capture: async () => pane, inject: async (_id, _text, _holds, _typing, box) => {
          write++
          const key = (when: typeof at) => { if (write === nth && at === when) t.controller.personTyped('h1') }
          key('read')
          box?.emptied()
          key('within')
          setTimeout(() => t.controller.promptTaken('h1'))
          return true
        } })
        t.controller.setTurnOpen('s1', false)
        if (at === 'before') t.controller.personTyped('h1')
        await drive(t)
        const { said, receipt } = message('last')
        t.controller.submit('s1', text, undefined, receipt, { client: 'local' })
        await pass(0)
        if (at === 'after') t.controller.personTyped('h1')
        return { t, said }
      }

      it.each<[string, string?]>([['the box empty'], ['a permission open', permission]])('no turn seen, %s: it is not told sent', async (_how, pane) => {
        const { t, said } = await typedOver(undefined, { pane })
        await pass(19_000)
        expect(said).toEqual(unsure)
        t.controller.forget('s1')
      })

      it('nor once the next message is typed', async () => {
        const { t, said } = await typedOver()
        await sendAll(t, ['and this'])
        expect(said).toEqual(unsure)
        t.controller.forget('s1')
      })

      it('nor in a running turn, as that ends', async () => {
        const { t, said } = await typedOver((run) => run.controller.onTurnStarted('s1', 'at work'))
        expect(said).toEqual([])
        t.controller.onTurnEnded('s1')
        expect(said).toEqual(unsure)
        t.controller.forget('s1')
      })

      it('nor by a turn of other words', async () => {
        const { t, said } = await typedOver()
        t.controller.onTurnStarted('s1', 'their own words')
        await pass(0)
        expect(said).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })

      // The engine begins a queued message's turn right after the one it was typed into.
      it.each([['that one\'s end told', [...unsure, ['sent']]], ['no end told', [['sent'], ['started']]]])('typed into a running turn, its own begins, %s: told sent then', async (how, told) => {
        const { t, said } = await typedOver((run) => run.controller.onTurnStarted('s1', 'at work'))
        if (how !== 'no end told') t.controller.onTurnEnded('s1')
        t.controller.onTurnStarted('s1', pasted('last'))
        await pass(0)
        expect(said).toEqual(told)
        t.controller.forget('s1')
      })

      it.each<[string, string, unknown[][]]>([
        ['of the next one alone: not told sent', pasted('and this'), unsure],
        ['of both, joined: told sent', 'last\nand this', [...unsure, ['sent']]],
      ])('typed into a running turn, the next typed behind it, a turn begins %s', async (_how, prompt, told) => {
        const { t, said } = await typedOver((run) => run.controller.onTurnStarted('s1', 'at work'))
        const [next] = await sendAll(t, ['and this'])
        t.controller.onTurnEnded('s1')
        t.controller.onTurnStarted('s1', prompt)
        await pass(0)
        expect(said).toEqual(told)
        expect(next).toEqual([['sent'], ['taken']])
        t.controller.forget('s1')
      })

      it('its paste only may have gone in, and the next one\'s turn begins: not told sent', async () => {
        const t = setup('claude', { inject: async (_id, words) => words === 'last' ? { state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' } : true })
        t.controller.onTurnStarted('s1', 'at work')
        const [said] = await sendAll(t, ['last', 'and this'])
        t.controller.onTurnEnded('s1')
        t.controller.onTurnStarted('s1', 'and this')
        await pass(0)
        expect(said).toEqual(unsure)
        t.controller.forget('s1')
      })

      it('behind one ahead whose turn begins: not known', async () => {
        const { t, said } = await typedOver((run) => sendAll(run, ['one']), { nth: 2 })
        t.controller.onTurnStarted('s1', 'one')
        await pass(0)
        expect(said).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })

      it('Codex, the running turn stopped by an answer and its box empty: not told sent', async () => {
        const idle = readFileSync(new URL('../engines/codex/__fixtures__/codex-0.175.0-idle-100x30.txt', import.meta.url), 'utf8')
        const { t, said } = await typedOver((run) => run.controller.onTurnStarted('s1', 'at work'), { pane: idle, engine: 'codex' })
        t.controller.onTurnEnded('s1', false, true)
        await pass(30_000)
        expect(said).toEqual(unsure)
        t.controller.forget('s1')
      })

      // It starts no turn to say so later, and what it opened, or did not, is on the screen.
      it('a slash command: taken, as ever', async () => {
        const { t, said } = await typedOver(undefined, { text: '/cost' })
        await pass(19_000)
        expect(said).toEqual([['taken']])
        t.controller.forget('s1')
      })

      // Its Enter waited for a permission: a key from before the look that read the box to hold exactly its words took nothing out.
      it.each<[string, 'before' | 'within', unknown[][]]>([
        ['answered the permission its Enter waited for: taken, as ever', 'before', [['taken']]],
        ['came as Harness looked, and pressed that Enter: not told sent', 'within', unsure],
      ])('the key %s', async (_what, at, told) => {
        let looks = 0
        const t: Run = setup('claude', { capture: async () => claudeBox(''),
          inject: async (_id, _text, _holds, _typing, box) => { box?.emptied(); return terminalEnterWithheld('permission_open') },
          left: { ...nothingLeft(), has: () => looks < 2, look: async () => {
            looks++
            if (looks === (at === 'before' ? 1 : 2)) t.controller.personTyped('h1')
            return looks < 2 ? { end: 'waits', reason: LEFT_IN_BOX } : { end: 'sent', result: { state: 'succeeded', dispatch: 'executed' } }
          } } })
        const { said, receipt } = message('last')
        t.controller.submit('s1', 'last', undefined, receipt, { client: 'local' })
        await pass(25_000)
        expect(said.filter(([what]) => what !== 'waits')).toEqual(told)
        t.controller.forget('s1')
      })

      it('its own turn begins: started', async () => {
        const { t, said } = await typedOver()
        t.controller.onTurnStarted('s1', 'last')
        await pass(19_000)
        expect(said).toEqual([['started']])
        t.controller.forget('s1')
      })

      it.each(['before', 'read', 'after'] as const)('one %s it, the box read empty after or typed by then: taken, as ever', async (at) => {
        const { t, said } = await typedOver(undefined, { at })
        await pass(19_000)
        expect(said).toEqual([['taken']])
        t.controller.forget('s1')
      })
    })

    it('a copy of the last is answered sent, and not typed', async () => {
      const t = setup(), again = message('q1')
      await sendAll(t, ['one', 'two'])
      t.controller.onTurnStarted('s1', 'one')
      await pass(0)
      t.controller.submit('s1', 'two', undefined, again.receipt)
      await pass(60_000)
      expect(again.said).toEqual([['sent']])
      expect(t.inject).toHaveBeenCalledTimes(2)
      t.controller.forget('s1')
    })

    it.each<[string, Parameters<typeof session>[0], string, Partial<SessionInputDeps>?]>([
      ['the turn is of someone else\'s words', 'claude', 'something else'],
      ['its paste only may have gone in', 'claude', 'one', { inject: async (_target, words) => words === 'one' || { state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' } }],
    ])('the last is not known: %s', async (_why, engine, prompt, over) => {
      const t = setup(engine, over), said = await sendAll(t, ['one', 'two'])
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(said).toEqual([[['taken']], [['prompt_mismatch']]])
      t.controller.forget('s1')
    })

    // Sent while the first is still being typed, the second is typed right behind it whatever the engine.
    it('the last is not known on an engine that takes none while a turn runs', async () => {
      const t = setup('commandcode'), last = message('q1')
      t.hang()
      t.send()
      await pass(0)
      t.controller.submit('s1', 'two', undefined, last.receipt)
      t.land()
      await pass(0)
      expect(t.inject).toHaveBeenCalledTimes(2)
      t.controller.onTurnStarted('s1', 'hello')
      expect(last.said).toEqual([['prompt_mismatch']])
      t.controller.forget('s1')
    })

    it.each<[string, (t: Run) => unknown]>([
      ['a turn of theirs began', t => t.controller.onTurnStarted('s1', 'one')],
      ['a turn ended', t => t.controller.onTurnEnded('s1')],
      ['the person stopped the agent', stop],
    ])('those ahead are let go once %s: their words begun again say nothing of a later message', async (_when, drive) => {
      for (const prompt of ['one', 'two']) {
        const t = setup(), later = message('later')
        await sendAll(t, ['one', 'two', 'three'])
        await drive(t)
        t.controller.setTurnOpen('s1', false)
        await pass(1_000)
        t.controller.submit('s1', 'four', undefined, later.receipt)
        await pass(0)
        t.controller.onTurnStarted('s1', prompt)
        await pass(0)
        expect(later.said).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      }
    })
  })

  // The engine sends what its box already held with the message, and records them as one prompt.
  describe('typed behind what the box already held', () => {
    const ask = 'what is wrong with this row?'
    const began = async (engine: Parameters<typeof session>[0], content: string, prompt: string) => {
      const t = setup(engine), { said, receipt } = message()
      t.controller.submit('s1', content, undefined, receipt)
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      t.controller.forget('s1')
      return said
    }

    it.each<[string, Parameters<typeof session>[0], string, string]>([
      ['a picture', 'claude', ask, `[Image #1] ${ask}`],
      ['pictures, and only a word', 'codex', 'why?', '[Image #1][Image #2]\nwhy?'],
      ['a picture, the message inside Claude Code\'s marks around a paste', 'claude', 'why?', '[Image #1]\n\n<pasted_content id="1c18">\nwhy?\n</pasted_content id="1c18">\n'],
      ['a draft', 'claude', ask, `About the login page: ${ask}`],
      ['a draft, on an engine whose record is compared whole', 'commandcode', ask, `About the login page: ${ask}`],
      ['a draft, the message sent with Windows line ends', 'claude', 'first line\r\nsecond line', 'a draft first line\nsecond line'],
    ])('it is sent, and counted as before: %s', async (_held, engine, content, prompt) => {
      expect(await began(engine, content, prompt)).toEqual([['sent'], ['prompt_mismatch']])
    })

    it.each<[string, string, string]>([
      ['a prompt of other words', ask, 'something else entirely'],
      ['one that only holds it', ask, `${ask} Never mind.`],
      ['one that ends with its letters, inside a word', ask, `some${ask}`],
      // A few letters may end anyone's prompt: said to be sent, one lost would never be seen again.
      ['a very short one, at the end of a prompt that may be the person\'s own', 'ok', 'does this look ok'],
      // A message without pictures is never read for marks (#6162): a path an engine may make one of, or a mark the person typed.
      ['a kept picture file\'s path, against a turn of one mark', '/data/pasted/file-1b4e28ba-logo.png', '[Image #1]'],
      ['a few letters behind a draft, that begin with a mark the person typed', '[Image #3]ok', 'a draft[Image #3]ok'],
    ])('it is not known: %s', async (_other, content, prompt) => {
      expect(await began('claude', content, prompt)).toEqual([['prompt_mismatch']])
    })

    // Engines record the two with nothing between them. What the box was read to hold right before the paste is the proof (#6124).
    describe('with the box read to hold a draft right before the paste', () => {
      const DONE = '⏺ Done.\n\n'
      const boxed = {
        claude: (...rows: string[]) => claudeBox(rows.join('\n  '), DONE),
        codex: (...rows: string[]) => DONE + codexComposer(rows.join('\n  ')),
        agy: (...rows: string[]) => DONE + agyBox(rows.join('\n  ')),
      }
      type Boxed = keyof typeof boxed
      const over = (screen: string): Partial<SessionInputDeps> => ({ inject: async () => ({ state: 'succeeded', dispatch: 'executed', over: screen }) })
      const beganOver = async (engine: Boxed, screen: string, content: string, prompt: string) => {
        const t = setup(engine, over(screen)), { said, receipt } = message()
        t.controller.submit('s1', content, undefined, receipt)
        await pass(0)
        t.controller.onTurnStarted('s1', prompt)
        await pass(0)
        t.controller.forget('s1')
        return said
      }
      const box = 'message from the box'

      describe.each(['claude', 'codex', 'agy'] as const)('%s', (engine) => {
        it.each<[string, string[], string, string]>([
          ['no blank at its end', ['half a thought'], box, `half a thought${box}`],
          ['a line break in it', ['half', 'a thought'], box, `half\na thought${box}`],
          ['a row that wraps inside a word', ['half a tho', 'ught'], box, `half a thought${box}`],
          ['a short message', ['half a thought'], 'ok, go', 'half a thoughtok, go'],
          ['a short message, a line break at its end', ['half a thought', ''], 'ok, go', 'half a thought\nok, go'],
        ])('it is sent, and counted as before: %s', async (_held, rows, content, prompt) => {
          expect(await beganOver(engine, boxed[engine](...rows), content, prompt)).toEqual([['sent'], ['prompt_mismatch']])
        })

        it.each<[string, string, string, string]>([
          ['their own prompt ends in the same words, and the box was empty', boxed[engine](''), box, `half a thought${box}`],
          ['the box held another draft', boxed[engine]('some other words'), box, `half a thought${box}`],
          ['the box held more than stands before it', boxed[engine]('and half a thought'), box, `half a thought${box}`],
          ['the box held a part of what stands before it', boxed[engine]('half a'), box, `half a thought${box}`],
          ['a prompt that only holds it', boxed[engine]('half a thought'), box, `half a thought${box}, never mind`],
          ['no box was found', `${DONE}half a thought`, box, `half a thought${box}`],
          ['nothing is drawn over the box, so its draft may begin out of sight', boxed[engine]('half a thought').replace(DONE, ''), box, `half a thought${box}`],
        ])('it is not known: %s', async (_other, screen, content, prompt) => {
          expect(await beganOver(engine, screen, content, prompt)).toEqual([['prompt_mismatch']])
        })

        it('one turn settles one of two alike, the box still drawn with the draft as the second was typed', async () => {
          const t = setup(engine, over(boxed[engine]('half a thought'))), first = message('m1'), second = message('m2')
          for (const { receipt } of [first, second]) {
            t.controller.submit('s1', box, undefined, receipt)
            await pass(0)
          }
          t.controller.onTurnStarted('s1', `half a thought${box}`)
          await pass(0)
          expect([first.said, second.said]).toEqual([[['taken']], [['prompt_mismatch']]])
          t.controller.forget('s1')
        })

        it('a draft read for one message says nothing of the next', async () => {
          const t = setup(engine), first = message('m1'), second = message('m2')
          t.inject.mockResolvedValueOnce({ state: 'succeeded', dispatch: 'executed', over: boxed[engine]('half a thought') })
          for (const { receipt } of [first, second]) {
            t.controller.submit('s1', box, undefined, receipt)
            await pass(0)
            t.controller.onTurnStarted('s1', `half a thought${box}`)
            await pass(0)
            t.controller.onTurnEnded('s1')
          }
          expect([first.said, second.said]).toEqual([[['sent'], ['prompt_mismatch']], [['prompt_mismatch']]])
          t.controller.forget('s1')
        })
      })

      // What an IDE has open stands before the draft, and in no prompt (#6246).
      it.each<[string, string[]]>([
        ['one row', ['[⧉ In a.md] half a thought']],
        ['the label over two rows', ['[⧉ In made-up-qua…henate', 'd-name.md] half a thought']],
      ])('it is sent beside the label of what an IDE has open: %s', async (_drawn, rows) => {
        for (const content of [box, 'ok, go']) {
          expect(await beganOver('claude', boxed.claude(...rows), content, `half a thought${content}`)).toEqual([['sent'], ['prompt_mismatch']])
        }
        expect(await beganOver('claude', boxed.claude(...rows, 'and more'), box, `half a thought${box}`)).toEqual([['prompt_mismatch']])
        expect(await beganOver('claude', boxed.claude(...rows), box, `${rows.join('')}${box}`)).toEqual([['sent'], ['prompt_mismatch']])
      })

      it('a short one inside Claude Code\'s marks around a paste is sent', async () => {
        const prompt = 'half a thought\n\n<pasted_content id="1c18">\nok, go\n</pasted_content id="1c18">\n'
        expect(await beganOver('claude', boxed.claude('half a thought'), 'ok, go', prompt)).toEqual([['sent'], ['prompt_mismatch']])
      })

      it.each<[string, Boxed, string, string]>([
        // Codex's label counts characters, and other words have as many.
        ['Codex drew a paste as its label', 'codex', boxed.codex('[Pasted Content 1200 chars]'), 'x'.repeat(1200)],
        ['Codex drew its placeholder', 'codex', boxed.codex('\u001b[2mAsk Codex to do anything\u001b[0m'), 'Ask Codex to do anything'],
        ['Claude Code drew a suggestion', 'claude', boxed.claude('\u001b[2mrun the tests\u001b[22m'), 'run the tests'],
        ['Claude Code capped the draft, its last rows alone in the box', 'claude',
          `${DONE}─── ↑ 12 more ${'─'.repeat(26)}\n  half a\n  thought\n${'─'.repeat(40)}\n  ? for shortcuts`, 'half a thought'],
      ])('it is not known: %s', async (_drawn, engine, screen, before) => {
        expect(await beganOver(engine, screen, box, before + box)).toEqual([['prompt_mismatch']])
      })

      it('it is not known when the engine\'s reader does not answer', async () => {
        const read = vi.fn(async () => { throw new Error('PRIVATE') })
        const t = setup('claude', { ...over(boxed.claude('half a thought')), submission: { ...inlineSubmission, read } }), { said, receipt } = message()
        t.controller.submit('s1', box, undefined, receipt)
        await pass(0)
        t.controller.onTurnStarted('s1', `half a thought${box}`)
        await pass(0)
        expect(read).toHaveBeenCalledOnce()
        expect(said).toEqual([['prompt_mismatch']])
        t.controller.forget('s1')
      })
    })
  })

  // It starts no turn of its own to say it was taken.
  describe('a slash command', () => {
    const MENU = 'Select Model and Effort\n› 1. gpt-5.6-sol (current)\n  2. gpt-5.6-terra'
    const SETTINGS = `${'─'.repeat(80)}\n Settings:  Status  Config  Usage\n\n ⌕ Search settings…\n\n ❯ Auto-compact   true\n\n Enter/Space to change · Esc to close`
    const SUGGESTED = ['  /model     choose what model', '\u001b[1;7m› /memories  configure memory\u001b[0m', '', '\u001b[1m›\u001b[0m /m', '', '  ? for shortcuts'].join('\n')
    const run = async (engine: Parameters<typeof session>[0], content: string, over: Partial<SessionInputDeps>, drive: (t: Run) => unknown = () => {}) => {
      const t = setup(engine, over), { said, receipt } = message()
      t.controller.submit('s1', content, undefined, receipt)
      await pass(0)
      await drive(t)
      await pass(120_000)
      t.controller.forget('s1')
      return said
    }

    it.each<[string, Parameters<typeof session>[0], string, Partial<SessionInputDeps>, unknown[]]>([
      ['its menu is open', 'codex', '/model', { capture: async () => MENU }, ['ambiguous', NOT_CONFIRMED]],
      ['its menu is open below an empty box', 'agy', '/model', { capture: async () => agyScreen('model-picker-1.6.3-110x32') }, ['ambiguous', NOT_CONFIRMED]],
      ['a view took the box\'s place', 'claude', '/config', { capture: async () => SETTINGS }, ['ambiguous', NOT_CONFIRMED]],
      ['it left a screen that shows no box', 'commandcode', '/model', { capture: async () => 'Pick a model' }, ['ambiguous', NOT_CONFIRMED]],
      ['a plugin\'s, with words after it', 'codex', '/my-plugin:check_all the build', { capture: async () => MENU }, ['ambiguous', NOT_CONFIRMED]],
    ])('whose Enter went in is sent, and counted as before; no other word is said, and it is not kept as left in the box: %s', async (_how, engine, content, over, counted) => {
      const onError = vi.fn(), keep = vi.fn()
      const left = { look: vi.fn(), touch: () => {}, has: () => false, keep, stop: vi.fn(), back: vi.fn(), holds: async () => null, going: () => () => true, turnStarted: async () => {}, stopped: () => false, entered: () => false, forget: vi.fn() }
      expect(await run(engine, content, { ...over, onError, left })).toEqual([['sent'], counted])
      expect(onError).not.toHaveBeenCalled()
      expect(keep).not.toHaveBeenCalled()
    })

    it('typed into a running turn it is told so once', async () => {
      const t = setup(), { said, receipt } = message()
      t.controller.setTurnOpen('s1', true)
      t.controller.submit('s1', '/compact', undefined, receipt)
      await pass(0)
      t.controller.onTurnEnded('s1')
      expect(said).toEqual([['sent'], ['taken']])
      t.controller.forget('s1')
    })

    it.each<[string, Parameters<typeof session>[0], string, Partial<SessionInputDeps>, unknown[], ((t: Run) => unknown)?]>([
      ['it is still in the box, under its suggestions', 'codex', '/model', { capture: async () => SUGGESTED }, ['ambiguous', NOT_CONFIRMED]],
      ['it never left the box', 'claude', '/model', { capture: async () => claudeBox('/model') }, ['not_submitted', NOT_ACCEPTED]],
      ['its screen is blank', 'claude', '/model', { capture: async () => '\n\n' }, ['ambiguous', NOT_CONFIRMED]],
      ['its screen can\'t be read', 'claude', '/model', { capture: async () => null }, ['ambiguous', NOT_CONFIRMED]],
      ['a paste that only may have gone in', 'codex', '/model', { capture: async () => MENU, inject: async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' }) },
        ['ambiguous', NOT_CONFIRMED]],
      ['any other message, with a menu open', 'codex', 'hello', { capture: async () => MENU }, ['ambiguous', NOT_CONFIRMED]],
      ['one that begins with a path, with a menu open', 'codex', '/some/path/a.ts is broken', { capture: async () => MENU }, ['ambiguous', NOT_CONFIRMED]],
      ['a turn ended that none saw begin', 'claude', '/compact', {}, ['turn_ended'], t => t.controller.onTurnEnded('s1')],
      ['its agent was closed', 'claude', '/exit', {}, ['ambiguous'], t => t.controller.forget('s1')],
    ])('is not said to be sent when nothing shows it: %s', async (_how, engine, content, over, ending, drive) => {
      const said = await run(engine, content, over, drive)
      expect(said).not.toContainEqual(['sent'])
      expect(said.at(-1)).toEqual(ending)
    })
  })

  // A phone's message with pictures (#6162): its paths go with it wherever it waits, to the writer, which pastes them.
  describe('with pictures', () => {
    const pictures = { files: ['/kept/picture-a.png', '/kept/picture-b.jpg'], words: 'hi' }
    const content = '[Image #][Image #]hi'
    /** The pictures its writer was given, each time it was written. */
    const written = (t: Run) => t.inject.mock.calls.filter(([, text]) => text === content).map(([, , , typing]) => typing?.pictures)

    it.each<[string, Parameters<typeof session>[0], (t: Run) => unknown, (t: Run) => unknown]>([
      ['at once', 'claude', () => {}, () => {}],
      ['queued behind a turn', 'cursor', t => t.controller.setTurnOpen('s1', true), t => t.controller.onTurnEnded('s1')],
      ['held by a move', 'claude', t => t.gate.hold('h1'), t => t.gate.release('h1')],
      ['behind another write', 'claude', t => { t.hang(); t.controller.submit('s1', 'before it') }, t => t.land()],
    ])('reach its writer %s', async (_where, engine, before, after) => {
      const t = setup(engine), m = message()
      await before(t)
      await pass(0)
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      await after(t)
      await pass(1_000)
      expect(written(t)).toEqual([pictures])
      t.controller.forget('s1')
    })

    it('reach its writer held for a Stop', async () => {
      const t = setup(), m = message()
      const stopped = stop(t)
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await stopped
      await pass(5_000)
      expect(written(t)).toEqual([pictures])
      t.controller.forget('s1')
    })

    it('reach its writer again once it gave way to the agent\'s first task', async () => {
      let ready = false
      const inject = vi.fn<SessionInputDeps['inject']>(async () => ready || terminalActionNotStarted('openclaw_not_ready'))
      const t = setup('claude', { inject })
      t.controller.submit('s1', content, undefined, message().receipt, undefined, pictures)
      await pass(2_500)
      t.controller.expectFirstTask('s1')
      t.controller.submitFirstTask('s1', 'Say hello')
      ready = true
      await pass(1_000)
      t.controller.onTurnStarted('s1', 'Say hello')
      t.controller.onTurnEnded('s1')
      await pass(1_000)
      const texts = inject.mock.calls.map(([, text]) => text)
      expect(texts.slice(texts.indexOf('Say hello'))).toEqual(['Say hello', content])
      expect(inject.mock.calls.at(-1)?.[3]?.pictures).toEqual(pictures)
      t.controller.forget('s1')
    })

    // As Claude Code 2.1.358 and Codex 0.180.0 record a message of two pictures and its words (engines/kit/submission.spec.ts).
    const recorded: Array<[string, Parameters<typeof session>[0], string]> = [
      ['Claude Code', 'claude', '[Image #1] [Image #2] hi'],
      ['Claude Code, its words inside its marks around a paste', 'claude', '[Image #1] [Image #2]\n\n<pasted_content id="1c18">\nhi\n</pasted_content id="1c18">\n'],
      ['Codex, its words on a line of their own', 'codex', '[Image #1][Image #2]\nhi'],
      ['Codex', 'codex', '[Image #1][Image #2] hi'],
    ]

    it.each(recorded)('its turn as %s records it is its own, and a copy hears it was sent', async (_as, engine, prompt) => {
      const t = setup(engine), m = message(), copy = message()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      t.controller.submit('s1', content, undefined, copy.receipt, undefined, pictures)
      expect(m.said).toEqual([['started']])
      expect(copy.said).toEqual([['sent']])
      expect(t.inject).toHaveBeenCalledOnce()
      t.controller.forget('s1')
    })

    it.each(recorded)('its turn as %s records it is its own when it begins while it is still being written', async (_as, engine, prompt) => {
      const t = setup(engine), m = message()
      t.hang()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      t.land()
      await pass(0)
      expect(m.said).toEqual([['started']])
      t.controller.forget('s1')
    })

    it.each<[string, Parameters<typeof session>[0], string]>([
      ['Claude Code', 'claude', '[Image #1] [Image #2]'],
      ['Codex', 'codex', '[Image #1][Image #2]'],
    ])('its turn of pictures alone, as %s records it, is its own', async (_as, engine, prompt) => {
      const t = setup(engine), m = message()
      t.controller.submit('s1', '[Image #][Image #]', undefined, m.receipt, undefined, { ...pictures, words: '' })
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(m.said).toEqual([['started']])
      t.controller.forget('s1')
    })

    // A command's pictures go after its words (#6162). Claude Code records `<command-name>/review</command-name>…<command-args>this
    // [Image #1]</command-args>`, which its reader makes `/review this [Image #1]` (engines/claude/normalize.ts).
    it.each<[string, Parameters<typeof session>[0], string, string, string]>([
      ['/review', 'claude', '/review this[Image #]', '/review this', '/review this [Image #1]'],
      ['/review, its words alone', 'claude', '/review[Image #]', '/review', '/review [Image #1]'],
      ['$skill', 'codex', '$skill go[Image #]', '$skill go', '$skill go [Image #1]'],
    ])('its turn of a command, %s, with a picture behind its words, is its own', async (_as, engine, typed, words, prompt) => {
      const t = setup(engine), m = message()
      t.controller.submit('s1', typed, undefined, m.receipt, undefined, { files: [pictures.files[0]!], words })
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(m.said).toEqual([['started']])
      t.controller.forget('s1')
    })

    it.each<[string, string, string]>([
      ['words that are no command, a picture behind them', '[Image #]review this', 'review this [Image #1]'],
      ['a command, the picture before it', '/review this[Image #]', '[Image #1] /review this'],
      ['a command, no picture behind it', '/review this[Image #]', '/review this'],
    ])('a turn of %s is not its own', async (_of, typed, prompt) => {
      const t = setup(), m = message()
      t.controller.submit('s1', typed, undefined, m.receipt, undefined, { files: [pictures.files[0]!], words: typed.replace('[Image #]', '') })
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(m.said).not.toContainEqual(['started'])
      t.controller.forget('s1')
    })

    it.each<[string, string]>([
      ['other words', '[Image #1] [Image #2] hello'],
      ['one picture fewer', '[Image #1] hi'],
      ['words before its pictures', 'look [Image #1] [Image #2] hi'],
    ])('a turn of %s is not its own', async (_of, prompt) => {
      const t = setup(), m = message()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      t.controller.onTurnStarted('s1', prompt)
      await pass(0)
      expect(m.said).not.toContainEqual(['started'])
      t.controller.forget('s1')
    })

    // A message without pictures is compared exactly as before: a mark in its turn is a picture its box already held.
    it('a message without them is compared as before', () => {
      expect(fingerprint('[Image #1] hi')).not.toBe(fingerprint('hi'))
      expect(fingerprint('[Image #3][Image #4]hi')).not.toBe(fingerprint('[Image #][Image #]hi'))
    })

    it('a writer that did not put them is told as not sent, nothing of it typed', async () => {
      const t = setup('claude', { inject: async () => terminalActionNotStarted('pictures_not_taken') }), m = message()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      expect(m.said).toEqual([['paste_failed', 'Not sent: Claude Code didn\'t take the picture.']])
      t.controller.forget('s1')
    })

    it('a picture refusal is logged by its reason, with no path or words', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const t = setup('claude', { inject: async () => terminalActionNotStarted('pictures_not_taken') }), m = message()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      const lines = warn.mock.calls.map((call) => call.join(' '))
      expect(lines.filter((line) => line.includes('pictures_not_taken'))).toHaveLength(1)
      expect(lines.filter((line) => line.includes('kept') || line.includes(pictures.words))).toEqual([])
      t.controller.forget('s1')
      warn.mockRestore()
    })

    // Pictures in, words not: an Enter there would send the pictures alone, so the person is not told to press it.
    it.each<[string, string]>([
      ['pictures_not_taken', 'Not sent: part of your message is left in Claude Code\'s prompt. Clear it in its terminal, then send again.'],
      ['pictures_permission_open', 'Not sent: Claude Code asked for permission first, and part of your message is left in its prompt. Answer it, clear the prompt, then send again.'],
    ])('a writer that left part of them in the box (%s) says so, and not to press Enter', async (reason, said) => {
      const t = setup('claude', { inject: async () => terminalEnterWithheld(reason) }), m = message()
      t.controller.submit('s1', content, undefined, m.receipt, undefined, pictures)
      await pass(0)
      expect(m.said).toEqual([['withheld', said]])
      t.controller.forget('s1')
    })

    it('a message without them is written as before', async () => {
      const t = setup()
      t.send()
      await pass(0)
      expect(t.inject.mock.calls[0]?.[3]).not.toHaveProperty('pictures')
      t.controller.forget('s1')
    })
  })
})

describe('pending input belongs to its original agent state', () => {
  afterEach(() => vi.useRealTimers())

  const pending = () => {
    let row = session('claude')
    let release!: (valid: boolean) => void
    const typed: string[] = [], outcomes: string[] = []
    const onDelivery = vi.fn(), onError = vi.fn()
    const validateRuntime = vi.fn(() => validateRuntime.mock.calls.length === 1
      ? new Promise<boolean>(resolve => { release = resolve }) : Promise.resolve(true))
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => row, validateRuntime,
      inject: async (_id, text) => { typed.push(text); return true },
      sendKey: async () => true, onDelivery, onError })
    controller.submit('s1', 'first person', undefined, outcome => outcomes.push(outcome))
    return { controller, typed, outcomes, onDelivery, onError, validateRuntime,
      release: () => release(true), replace: () => { row = { ...row, sessionId: 'replacement' } } }
  }

  it.each(['direct', 'drained'] as const)('can cancel a %s delivery waiting for an earlier write', async route => {
    vi.useFakeTimers()
    const t = pending()
    const release = route === 'drained' ? t.controller.acquireControl('s1') : undefined
    t.controller.submit('s1', 'withdrawn', 'feature:later')
    release?.()
    expect(t.controller.cancelDelivery('feature:later')).toBe(true)
    expect(t.controller.cancelDelivery('feature:later')).toBe(false)
    t.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.typed).toEqual(['first person'])
    expect(t.onDelivery.mock.calls.filter(([event]) => event.state === 'rejected')).toEqual([
      [{ sessionId: 's1', deliveryId: 'feature:later', state: 'rejected', reason: 'cancelled' }],
    ])
    t.controller.forget('s1')
  })

  it.each(['direct', 'drained'] as const)('drops %s service and person writes when the agent is replaced', async route => {
    vi.useFakeTimers()
    const t = pending(), person = vi.fn()
    const release = route === 'drained' ? t.controller.acquireControl('s1') : undefined
    t.controller.submit('s1', 'old service', 'feature:later')
    t.controller.submit('s1', 'old person', undefined, person)
    release?.()
    t.controller.forget('s1')
    t.replace()
    t.controller.submit('s1', 'new person')
    t.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.typed).toEqual(['new person'])
    expect(t.outcomes).toEqual(['agent_gone'])
    expect(person.mock.calls).toEqual([['agent_gone', 'This harness is no longer available.']])
    expect(t.onDelivery.mock.calls.filter(([event]) => event.state === 'rejected')).toEqual([
      [{ sessionId: 's1', deliveryId: 'feature:later', state: 'rejected', reason: 'agent_gone' }],
    ])
    expect(t.validateRuntime).toHaveBeenCalledTimes(2)
    t.controller.forget('s1')
  })

  it('bounds pending writes even when each is cancelled, and releases their capacity when consumed', async () => {
    vi.useFakeTimers()
    const t = pending()
    for (let i = 0; i < 8; i++) {
      t.controller.submit('s1', `cancel ${i}`, `feature:${i}`)
      expect(t.controller.cancelDelivery(`feature:${i}`)).toBe(true)
    }
    const refused = vi.fn()
    t.controller.submit('s1', 'ninth', undefined, refused)
    expect(refused.mock.calls).toEqual([['queue_full', 'This agent already has too many queued messages. Try again after the current operation finishes.']])
    t.release()
    await vi.advanceTimersByTimeAsync(0)
    t.controller.submit('s1', 'capacity returned')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.typed).toEqual(['first person', 'capacity returned'])
    t.controller.forget('s1')
    expect(t.onDelivery.mock.calls.filter(([event]) => event.state === 'rejected')).toHaveLength(8)
  })

  it('counts UTF-8 bytes across pending service and person writes', async () => {
    vi.useFakeTimers()
    const t = pending(), refused = vi.fn()
    t.controller.submit('s1', 'é'.repeat(6 * 1024), 'feature:large')
    t.controller.submit('s1', 'é'.repeat(6 * 1024))
    t.controller.submit('s1', 'x', undefined, refused)
    expect(refused.mock.calls).toEqual([['queue_full', 'This agent already has too many queued messages. Try again after the current operation finishes.']])
    t.controller.forget('s1')
    t.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.typed).toEqual([])
  })

  it.each(['move', 'refused move', 'cancel'] as const)('drops service and person messages held for a %s before replacement', async hold => {
    vi.useFakeTimers()
    const gate = new MoveGate(), typed: string[] = [], onDelivery = vi.fn(), person = vi.fn(), onError = vi.fn()
    let pressed!: (ok: boolean) => void
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async (_id, text) => { typed.push(text); return true },
      sendKey: () => new Promise<boolean>(resolve => { pressed = resolve }), onError, onDelivery, moveGate: gate }))
    if (hold !== 'cancel') gate.hold('h1')
    else { controller.cancel('s1'); await vi.advanceTimersByTimeAsync(0) }
    controller.submit('s1', 'old service', 'feature:held')
    controller.submit('s1', 'old person', undefined, person)
    controller.forget('s1')
    controller.setTurnOpen('s1', false)
    if (hold === 'move') await gate.release('h1')
    else if (hold === 'refused move') await gate.refuse('h1')
    else { pressed(true); await vi.advanceTimersByTimeAsync(250) }
    controller.submit('s1', 'new person')
    await vi.advanceTimersByTimeAsync(0)
    expect(typed).toEqual(['new person'])
    expect(onError).not.toHaveBeenCalled()
    expect(person.mock.calls).toEqual([['agent_gone', 'This harness is no longer available.']])
    expect(onDelivery.mock.calls.filter(([event]) => event.state === 'rejected')).toEqual([
      [{ sessionId: 's1', deliveryId: 'feature:held', state: 'rejected', reason: 'agent_gone' }],
    ])
    controller.forget('s1')
  })

  it('does not arm confirmation after a forgotten paste finishes, and continues after a failed write', async () => {
    vi.useFakeTimers()
    let complete!: (ok: boolean) => void
    const person = vi.fn(), onSubmitted = vi.fn(), typed: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('claude'), validateRuntime: async () => true,
      inject: async (_id, text) => {
        typed.push(text)
        if (text === 'old paste') return new Promise<boolean>(resolve => { complete = resolve })
        if (text === 'failed') throw new Error('terminal unavailable')
        return true
      }, sendKey: async () => true, onError: vi.fn(), onSubmitted })
    controller.submit('s1', 'old paste', undefined, person)
    await vi.advanceTimersByTimeAsync(0)
    controller.forget('s1')
    controller.submit('s1', 'failed')
    controller.submit('s1', 'new person')
    complete(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(typed).toEqual(['old paste', 'failed', 'new person'])
    expect(person.mock.calls).toEqual([['ambiguous', 'This harness is no longer available.']])
    expect(onSubmitted.mock.calls).toEqual([['s1', 'new person']])
    controller.forget('s1')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not let an old control release unlock the replacement agent', async () => {
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true,
      inject: async () => true, sendKey: async () => true, onError: vi.fn() })
    const oldRelease = controller.acquireControl('s1')!
    controller.forget('s1')
    const newRelease = controller.acquireControl('s1')!
    oldRelease()
    expect(controller.acquireControl('s1')).toBeNull()
    newRelease()
    expect(controller.acquireControl('s1')).not.toBeNull()
    controller.forget('s1')
  })
})

// What a restart into another home asks as its hold begins: the gate counts only what comes after that.
describe('input on its way into an agent\'s pane', () => {
  afterEach(() => vi.useRealTimers())
  /** One of Claude Code's, whose messages land when [land] lets them and whose cancel's key when [pressed] does. */
  const fixture = () => {
    let land!: () => void, press!: () => void
    const landed = new Promise<void>(resolve => { land = resolve }), pressed = new Promise<void>(resolve => { press = resolve })
    const typed: string[] = []
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true,
      inject: async (_id, text) => { await landed; typed.push(text); return true },
      sendKey: async () => { await pressed; return true }, onError: vi.fn() }))
    return { controller, land, press, typed }
  }

  it('is none for an agent nothing was sent to, a turn of its own running or not', () => {
    const { controller } = fixture()
    expect(controller.underWay('h1')).toBe(false)
    controller.setTurnOpen('s1', true)
    expect(controller.underWay('h1')).toBe(false)
    expect(controller.underWay('another')).toBe(false)
    controller.forget('s1')
  })

  it.each([['its own id', 'h1'], ['its session\'s', 's1']])('is a message sent by %s, until its turn starts', async (_by, id) => {
    vi.useFakeTimers()
    const { controller, land, typed } = fixture()
    controller.submit(id, 'hello')
    expect(controller.underWay('h1')).toBe(true)
    land()
    await vi.advanceTimersByTimeAsync(0)
    // Typed, and its Enter can be pressed again until a turn takes it.
    expect([typed, controller.underWay('h1')]).toEqual([['hello'], true])
    controller.onTurnStarted(id, 'hello')
    controller.onTurnEnded(id)
    expect(controller.underWay('h1')).toBe(false)
    controller.forget(id)
  })

  it('is a control, until its caller lets go', () => {
    const { controller } = fixture()
    const release = controller.acquireControl('h1', { forAnswer: true })!
    expect(controller.underWay('h1')).toBe(true)
    release()
    expect(controller.underWay('h1')).toBe(false)
    controller.forget('h1')
  })

  it('is a cancel\'s key, and the message it holds until it is typed', async () => {
    vi.useFakeTimers()
    const { controller, land, press, typed } = fixture()
    land()
    controller.cancel('h1')
    expect(controller.underWay('h1')).toBe(true)
    controller.submit('h1', 'sent meanwhile')
    press()
    await vi.advanceTimersByTimeAsync(0)
    expect([typed, controller.underWay('h1')]).toEqual([[], true])
    await vi.advanceTimersByTimeAsync(250)
    expect([typed, controller.underWay('h1')]).toEqual([['sent meanwhile'], true])
    controller.forget('h1')
    expect(controller.underWay('h1')).toBe(false)
  })
})

// What a restart that waits for no rest lets go in before it stops the engine (#6398): the part of the input on its way that
// is being typed, until its engine said it took it. Waited for too, the turn that a busy engine keeps a message for would hold
// it for the whole of its 3 s.
describe('input being typed into an agent\'s pane', () => {
  const typing = (controller: SessionInputController, id = 'h1'): boolean => controller.typing(id)
  const fixture = (moveGate?: MoveGate) => {
    let land!: () => void
    const landed = new Promise<void>(resolve => { land = resolve })
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission, ...(moveGate ? { moveGate } : {}),
      getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true,
      inject: async () => { await landed; return true }, sendKey: async () => true, onError: vi.fn() }))
    return { controller, land }
  }
  afterEach(() => vi.useRealTimers())

  it('is none for an agent nothing is sent to, a turn of its own running or not', () => {
    const { controller } = fixture()
    expect(typing(controller)).toBe(false)
    controller.setTurnOpen('s1', true)
    expect([typing(controller), typing(controller, 'another')]).toEqual([false, false])
    controller.forget('s1')
  })

  it('is a message until all of it is in and its engine said it took it, and not while it waits for the turn that takes it', async () => {
    vi.useFakeTimers()
    const { controller, land } = fixture()
    controller.submit('h1', 'hello')
    await vi.advanceTimersByTimeAsync(0)
    expect([typing(controller), controller.underWay('h1')]).toEqual([true, true])
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(typing(controller)).toBe(true)
    controller.promptTaken('h1')
    expect([typing(controller), controller.underWay('h1')]).toEqual([false, true])
    controller.forget('h1')
  })

  // Counted, a draft that stays had every restart wait the whole of its 3 s (#6398).
  it("is no message that waits for the person's draft to go", async () => {
    vi.useFakeTimers()
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true,
      inject: async () => ({ state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }), sendKey: async () => true, onError: vi.fn() }))
    controller.submit('h1', 'from outside', 'device-1')
    await vi.advanceTimersByTimeAsync(5_500)
    expect([typing(controller), controller.underWay('h1')]).toEqual([false, true])
    controller.forget('h1')
  })

  // A restart lets no message begin while it waits for the last one to be in: counted, those would keep it waiting (#6398).
  it.each([['an app\'s', undefined], ['a delivery', 'device-1']])('is no message refused before a byte of it, asked again until its pane takes it (%s)', async (_what, deliveryId) => {
    vi.useFakeTimers()
    let open = false
    const inject = vi.fn(async () => open || terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true,
      inject, sendKey: async () => true, onError: vi.fn() }))
    controller.submit('h1', 'sent after the press', deliveryId)
    await vi.advanceTimersByTimeAsync(1_000)
    expect([typing(controller), controller.underWay('h1'), inject.mock.calls.length > 1]).toEqual([false, true, true])
    open = true
    await vi.advanceTimersByTimeAsync(250)
    expect(typing(controller)).toBe(true)
    controller.forget('h1')
  })

  // A move to a grid holds the pane while it replaces the engine: counted, it waited the whole 3 s for itself. The keys of any
  // other caller count as they land (terminals/control.ts `landed`).
  it('is no pane that a caller holds: a move to a grid holds it while it replaces the engine', () => {
    const { controller } = fixture()
    const release = controller.acquireControl('h1')!
    expect(typing(controller)).toBe(false)
    release()
    controller.forget('h1')
  })

  it('is no message that came once the agent was held: that one waits for the new engine', async () => {
    const gate = new MoveGate(), { controller } = fixture(gate)
    gate.hold('h1')
    controller.submit('h1', 'sent after the press')
    expect(typing(controller)).toBe(false)
    controller.forget('h1')
    await gate.refuseQueued('h1')
  })

  // Claude Code writes a message down only once its prompt hook ran, a second or more on a slow computer: stopped before
  // that, the message is in no file and nothing could send it again (#6398).
  it('is a message in until its engine said it took it, each word the oldest one\'s, each 3 s at most', async () => {
    vi.useFakeTimers()
    const { controller, land } = fixture()
    land()
    controller.setTurnOpen('s1', true)
    controller.submit('h1', 'one')
    await vi.advanceTimersByTimeAsync(600)
    controller.submit('h1', 'two')
    await vi.advanceTimersByTimeAsync(400)
    expect(typing(controller)).toBe(true)
    controller.promptTaken('h1')
    expect(typing(controller)).toBe(true)
    controller.promptTaken('h1')
    expect(typing(controller)).toBe(false)
    controller.submit('h1', 'and then')
    await vi.advanceTimersByTimeAsync(2_999)
    expect(typing(controller)).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(typing(controller)).toBe(false)
    controller.forget('h1')
  })

  // Told sent at its Enter, a message typed into a running turn and stopped before its engine took it was lost with nothing
  // said (#6398): it is sent once its engine says it took it, not confirmed if it is stopped first, and sent as before 3 s after
  // its Enter if neither came (its hooks off, or slow): an agent at work for an hour never leaves it unanswered.
  const UNCONFIRMED = 'The message delivery could not be confirmed. Check the agent before trying again.'
  it.each([['said it took it', [['sent']]], ['was stopped first', [['unknown', UNCONFIRMED]]], ['said nothing for 3 s', [['sent']]]] as const)(
    'is told what became of a message typed into a running turn once its engine %s, and nothing more', async (how, told) => {
      vi.useFakeTimers()
      const { controller, land } = fixture(), said: unknown[][] = []
      land()
      controller.setTurnOpen('h1', true)
      controller.submit('h1', 'one', undefined, Object.assign(() => {}, { id: 'm1', became: (...ending: [string, string?]) => { said.push(ending.filter((part) => part !== undefined)) } }))
      await vi.advanceTimersByTimeAsync(100)
      expect(said).toEqual([])
      if (how === 'said it took it') controller.promptTaken('h1')
      if (how === 'was stopped first') controller.engineEnds('h1')
      if (how === 'said nothing for 3 s') {
        await vi.advanceTimersByTimeAsync(2_899)
        expect(said).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
      }
      controller.engineEnds('h1')
      controller.promptTaken('h1')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(said).toEqual(told)
      controller.forget('h1')
    })

  // A Stop leaves the engine running, with the message in its queue or back in its box: sent stands, as before.
  it('keeps a message typed into a running turn sent, where a Stop comes before its engine says it took it', async () => {
    vi.useFakeTimers()
    const { controller, land } = fixture(), said: unknown[] = []
    land()
    controller.setTurnOpen('h1', true)
    controller.submit('h1', 'one', undefined, Object.assign((outcome: unknown) => { said.push(outcome) }, { id: 'm1', became: (ending: string) => { said.push(ending) } }))
    await vi.advanceTimersByTimeAsync(100)
    void controller.cancel('h1')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(said).toEqual(['sent', 'cancelled'])
    controller.forget('h1')
  })

  // A sender by `harness send` is answered by the same word, and once: delivered says it was given over, so not before it.
  it.each([['said it took it', 'typed_mid_turn'], ['was stopped first', 'dispatch_ambiguous'], ['said nothing for 3 s', 'typed_mid_turn']] as const)(
    'answers a delivery typed into a running turn once its engine %s', async (how, reason) => {
      vi.useFakeTimers()
      const ends: unknown[] = [], waits: unknown[] = []
      const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true, beforeTeamWrite: async () => null,
        inject: async () => true, sendKey: async () => true, onError: vi.fn(),
        onDelivery: ({ state, reason: why }) => { (state === 'queued' ? waits : ends).push(why ? `${state} ${why}` : state) } }))
      controller.setTurnOpen('h1', true)
      controller.submit('h1', 'one', 'team:msg:1')
      await vi.advanceTimersByTimeAsync(100)
      // Its mailbox hears that its Enter went in: no other way gives it meanwhile (messages/mailbox.ts).
      expect([waits, ends]).toEqual([['queued', 'queued entered'], []])
      if (how === 'said it took it') controller.promptTaken('h1')
      if (how === 'was stopped first') controller.engineEnds('h1')
      await vi.advanceTimersByTimeAsync(2_899)
      expect(ends.length > 0).toBe(how !== 'said nothing for 3 s')
      await vi.advanceTimersByTimeAsync(3_000)
      controller.engineEnds('h1')
      expect(ends).toEqual([...how === 'was stopped first' ? [] : ['delivered'], `unknown ${reason}`])
      controller.forget('h1')
    })

  // A message with a delivery id takes the delivery's path, its receipt with it, and one without takes the person's
  // ([inject]): each message waits for one word, and none is told twice.
  it('waits for one word for a message with both a delivery id and a receipt, and tells its delivery alone, once', async () => {
    vi.useFakeTimers()
    const ends: unknown[] = [], said: unknown[][] = []
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: id => ['s1', 'h1'].includes(id) ? session('claude') : undefined, validateRuntime: async () => true, beforeTeamWrite: async () => null,
      inject: async () => true, sendKey: async () => true, onError: vi.fn(),
      onDelivery: ({ state, reason: why }) => { if (state !== 'queued') ends.push(why ? `${state} ${why}` : state) } }))
    controller.setTurnOpen('h1', true)
    controller.submit('h1', 'one', 'dial:1', Object.assign((...outcome: unknown[]) => { said.push(['counted', ...outcome]) },
      { id: 'm1', became: (...ending: [string, string?]) => { said.push(ending.filter((part) => part !== undefined)) } }))
    await vi.advanceTimersByTimeAsync(100)
    expect([ends, said]).toEqual([[], []])
    controller.promptTaken('h1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect([ends, said]).toEqual([['delivered', 'unknown typed_mid_turn'], []])
    controller.forget('h1')
  })

  it('is no message in an engine that says nothing as it takes one', async () => {
    vi.useFakeTimers()
    const controller = new SessionInputController(untilStopped({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: id => ['s1', 'h1'].includes(id) ? session('codex') : undefined, validateRuntime: async () => true,
      inject: async () => true, sendKey: async () => true, onError: vi.fn() }))
    controller.setTurnOpen('s1', true)
    controller.submit('h1', 'hello')
    await vi.advanceTimersByTimeAsync(0)
    expect(typing(controller)).toBe(false)
    controller.forget('h1')
  })
})

describe('while the agent changes host', () => {
  it('refuses messages and control after the transient hold is removed from an uncertain move', async () => {
    let refused = false
    const gate = new MoveGate(() => refused), inject = vi.fn(async () => true), onDelivery = vi.fn(), receipt = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true, inject, sendKey: async () => true,
      capture: async () => codexComposer(''), onError: vi.fn(), onDelivery, moveGate: gate })
    gate.hold('h1'); refused = true; await gate.release('h1')
    controller.submit('s1', 'held message', 'fixture:held', receipt)
    expect(controller.acquireControl('s1')).toBeNull()
    await vi.waitFor(() => expect(receipt).toHaveBeenCalledWith('held', 'This harness is held until the daemon restarts.'))
    expect(onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'fixture:held', state: 'rejected', reason: 'held' })
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('settles every earlier queued delivery when its pending drain is refused', async () => {
    let refused = false
    const gate = new MoveGate(() => refused), inject = vi.fn(async () => true), onDelivery = vi.fn()
    const receipts = [vi.fn(), vi.fn()]
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'), validateRuntime: async () => true, inject, sendKey: async () => true,
      onError: vi.fn(), onDelivery, moveGate: gate })
    controller.setTurnOpen('s1', true)
    receipts.forEach((receipt, i) => controller.submit('s1', `queued ${i}`, `fixture:${i}`, receipt))
    gate.hold('h1'); controller.onTurnEnded('s1'); refused = true; await gate.release('h1')
    for (const receipt of receipts) expect(receipt).toHaveBeenCalledExactlyOnceWith('held', 'This harness is held until the daemon restarts.')
    expect(onDelivery.mock.calls.filter(([event]) => event.state === 'rejected' && event.reason === 'held')).toHaveLength(2)
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it('rechecks refusal after runtime validation before the first native write', async () => {
    let refused = false, validated!: () => void, finish!: () => void
    const entered = new Promise<void>(resolve => { validated = resolve })
    const pending = new Promise<void>(resolve => { finish = resolve })
    const gate = new MoveGate(() => refused), inject = vi.fn(async () => true), receipt = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => { validated(); await pending; return true }, inject,
      sendKey: async () => true, capture: async () => codexComposer(''), onError: vi.fn(), moveGate: gate })
    controller.submit('s1', 'pending validation', undefined, receipt)
    await entered; refused = true; finish()
    await vi.waitFor(() => expect(receipt).toHaveBeenCalledWith('held', 'This harness is held until the daemon restarts.'))
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  it.each([
    ['nothing started again', 'stopped', 'runtime_gone', 'Not sent: this harness is not running.'],
    ['an uncertain move', 'held', 'held', 'This harness is held until the daemon restarts.'],
  ] as const)('a message held through %s is refused once, as itself, with the words for it', async (_name, reason, outcome, words) => {
    const gate = new MoveGate(), typed: string[] = [], onDelivery = vi.fn(), onError = vi.fn(), person = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true,
      inject: async (_target, content) => { typed.push(content); return true }, sendKey: async () => true,
      capture: async () => codexComposer(''), onError, onDelivery, moveGate: gate })
    gate.hold('h1')
    controller.submit('s1', 'a feature', 'fixture:held')
    controller.submit('s1', 'a person', undefined, person)
    controller.submit('s1', 'a teammate', 'team:held')
    await (reason === 'stopped' ? gate.refuseQueued('h1') : gate.refuse('h1'))
    expect(onDelivery.mock.calls).toEqual([
      [{ sessionId: 's1', deliveryId: 'fixture:held', state: 'rejected', reason }],
      [{ sessionId: 's1', deliveryId: 'team:held', state: 'rejected', reason }],
    ])
    expect(person.mock.calls).toEqual([[outcome, words]])
    // A teammate's message is its sender's to hear of, not the person's.
    expect(onError.mock.calls).toEqual([['s1', words], ['s1', words]])
    expect(typed).toEqual([])
    // Not held any more: the next message goes through.
    controller.submit('s1', 'next')
    await vi.waitFor(() => expect(typed).toEqual(['next']))
    controller.forget('s1')
  })

  it('messages queued for a turn that ends in the hold are refused with the words for an agent that did not start again', async () => {
    const gate = new MoveGate(), inject = vi.fn(async () => true), onDelivery = vi.fn(), onError = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session('commandcode'), validateRuntime: async () => true, inject, sendKey: async () => true,
      onError, onDelivery, moveGate: gate })
    controller.setTurnOpen('s1', true)
    for (const id of ['fixture:0', 'fixture:1']) controller.submit('s1', id, id)
    gate.hold('h1'); controller.onTurnEnded('s1')
    await gate.refuseQueued('h1')
    expect(onDelivery.mock.calls.map(([event]) => event).filter(event => event.state === 'rejected')).toEqual([
      { sessionId: 's1', deliveryId: 'fixture:0', state: 'rejected', reason: 'stopped' },
      { sessionId: 's1', deliveryId: 'fixture:1', state: 'rejected', reason: 'stopped' },
    ])
    expect(onError.mock.calls).toEqual(Array(2).fill(['s1', 'Not sent: this harness is not running.']))
    expect(inject).not.toHaveBeenCalled()
    controller.forget('s1')
  })

  const controllerWith = (gate: MoveGate, inject: (target: string, content: string) => Promise<boolean>) =>
    new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: (id) => id === 's1' ? session() : id === 's2' ? { ...session(), sessionId: 's2', agentId: 'h2' } : undefined,
      validateRuntime: async () => true, inject, sendKey: async () => true,
      capture: async () => codexComposer(''), onError: vi.fn(), moveGate: gate })

  it('a harness send during a hold is delivered after release', async () => {
    const gate = new MoveGate()
    const injected: string[] = []
    const controller = controllerWith(gate, async (_target, content) => { injected.push(content); return true })
    gate.hold('h1')
    controller.submit('s1', 'sent while it moves')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(injected).toEqual([])
    await gate.release('h1')
    await vi.waitFor(() => expect(injected).toEqual(['sent while it moves']))
    controller.forget('s1')
  })

  it('a held message can be cancelled, and nothing is typed at release', async () => {
    const gate = new MoveGate()
    const injected: string[] = []
    const onDelivery = vi.fn()
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true,
      inject: async (_target, content) => { injected.push(content); return true }, sendKey: async () => true,
      capture: async () => codexComposer(''), onError: vi.fn(), onDelivery, beforeTeamWrite: async () => null, moveGate: gate })
    gate.hold('h1')
    controller.submit('s1', 'retired before it was typed', 'team:d1')
    expect(controller.cancelDelivery('team:d1')).toBe(true)
    expect(onDelivery).toHaveBeenCalledWith({ sessionId: 's1', deliveryId: 'team:d1', state: 'rejected', reason: 'cancelled' })
    await gate.release('h1')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(injected).toEqual([])
    expect(controller.cancelDelivery('team:d1')).toBe(false)
    controller.forget('s1')
  })

  it('held messages count against the queue\'s limits', async () => {
    const gate = new MoveGate()
    const onError = vi.fn()
    const injected: string[] = []
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => session(), validateRuntime: async () => true,
      inject: async (_target, content) => { injected.push(content); return true }, sendKey: async () => true,
      capture: async () => codexComposer(''), onError, moveGate: gate })
    gate.hold('h1')
    const outcomes: string[] = []
    for (let i = 0; i < 9; i++) controller.submit('s1', `m${i}`, undefined, (o) => { outcomes.push(o) })
    expect(outcomes).toEqual(['queue_full'])
    expect(onError).toHaveBeenCalledWith('s1', 'This agent already has too many queued messages. Try again after the current operation finishes.')
    controller.forget('s1')
  })

  it('held keystrokes behind a held message land after its Enter', async () => {
    const gate = new MoveGate()
    const order: string[] = []
    const controller = controllerWith(gate, async (_target, content) => {
      order.push(`paste:${content}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
      order.push('enter')
      return true
    })
    gate.hold('h1')
    controller.submit('s1', 'the message')
    // A keystroke typed into the agent's stream after the message, held by the same gate.
    gate.enqueue('h1', async () => { order.push('key') })
    await gate.release('h1')
    expect(order).toEqual(['paste:the message', 'enter', 'key'])
    controller.forget('s1')
  })

  it('control is never handed out onto the pane being replaced, and is given again after the move', async () => {
    const gate = new MoveGate()
    const controller = controllerWith(gate, async () => true)
    gate.hold('h1')
    // Refused as a busy pane is: device input asks again every 100 ms, so its write waits rather than
    // reaching the old pane.
    expect(controller.acquireControl('s1')).toBeNull()
    expect(controller.acquireControl('s1', { forAnswer: true })).toBeNull()
    expect(gate.touched('h1')).toBe(true)
    await gate.release('h1')
    const release = controller.acquireControl('s1')
    expect(release).toBeTypeOf('function')
    release!()
    controller.forget('s1')
  })

  it('nothing is held for other agents', async () => {
    const gate = new MoveGate()
    const injected: string[] = []
    const controller = controllerWith(gate, async (_target, content) => { injected.push(content); return true })
    gate.hold('h1')
    controller.submit('s2', 'to the other agent')
    await vi.waitFor(() => expect(injected).toEqual(['to the other agent']))
    controller.forget('s1')
    controller.forget('s2')
  })
})

// #6217, the second design: an app marks what it puts in an agent's box itself (`appPaste`, `appInput`, an upload's put
// "app"). Per pane, the computer keeps whose marked puts came in since the box was last known empty, and whether a key was
// typed: a message from an app that says `marksPuts` goes with its own puts and waits for anything else. An older app's
// message is typed as on 0.7.98.
describe('the app\'s marked puts (#6217)', () => {
  afterEach(() => vi.restoreAllMocks())

  const PHONE = 'identity-phone', DESKTOP = 'local'
  /** [slept]: after each second a message waits for the box. */
  function rig(engine: RegisteredSession['engine'] = 'claude', slept: () => void = () => {}, submission: SubmissionReader = inlineSubmission) {
    /** [during]: once, while a write holds the pane, after its read and before its Enter. */
    /** [unread]: the box not read in the lock, a pane whose prompt row wasn't found say: typed as it stands. */
    const run = { box: '', clock: 0, refuse: false, unread: false, during: undefined as (() => void) | undefined }
    const written: string[] = [], holds: unknown[] = [], lines: string[] = [], outcomes: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...line: unknown[]) => { lines.push(line.join(' ')) })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // The core's write under the pane's lock (core/input.ts `personHold`): a box read empty starts the record again, and a
    // draft is weighed by it.
    const inject: SessionInputDeps['inject'] = async (_target, text, hold, _typing, box) => {
      holds.push(hold)
      if (hold === 'person' && !run.unread) {
        if (!run.box) box?.emptied()
        else if (!await box?.verdict(async (words) => run.box === words)) return terminalActionNotStarted('box_not_empty')
      }
      if (run.refuse) { run.refuse = false; return terminalActionRejected('gone') }
      const during = run.during
      run.during = undefined
      during?.()
      written.push(run.box + text)
      run.box = ''
      return true
    }
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission,
      getSession: () => session(engine), validateRuntime: async () => true, inject, sendKey: async () => true, onError: () => {},
      now: () => run.clock, sleep: async (ms) => { run.clock += ms; slept() } })
    /** A marked put from [client] (core/main.ts `onPut`), and the box as it then stands. */
    const put = (client: string | null, box: string) => { controller.appPut('h1', client); run.box = box }
    /** An app's message, with `marksPuts` when it says whose it is. */
    const send = (text: string, client?: string | null) => controller.submit('s1', text, undefined,
      (outcome) => { outcomes.push(outcome) }, client === undefined ? null : { client })
    const verdicts = () => lines.filter((line) => line.includes('hold · ')).map((line) => line.slice(line.indexOf('hold · ')))
    /** The record known: a turn of the person's ran, its box empty since. */
    const known = () => { controller.onTurnStarted('s1', 'an earlier ask'); controller.onTurnEnded('s1') }
    /** It waited for the box all its three minutes, nothing typed. */
    const waited = async () => {
      await vi.waitFor(() => expect(outcomes).toEqual(['held']))
      expect(written).toEqual([])
    }
    return { run, controller, written, holds, outcomes, put, send, verdicts, known, waited }
  }

  it('a put with no client (a tool\'s or a guest\'s) beside the app\'s own: it waits, logged other', async () => {
    const t = rig()
    t.known()
    t.put(PHONE, '[Image #1] ')
    t.put(null, '[Image #1] /tmp/notes.txt ')
    t.send('describe this', PHONE)
    await t.waited()
    expect(t.verdicts()).toEqual(['hold · other'])
    t.controller.forget('s1')
  })

  it.each<[string, Array<string>]>([
    ['a picture', ['[Image #1] ']],
    ['a file', ['[Pasted text #1 +12 lines] ']],
    ['a space', [' ']],
    ['a path', ['/Users/someone/Desktop/plan.png ']],
    ['clear keys', ['[Image #1] old words', '[Image #1] ']],
  ])('each marked way (a picture, a file, a space, a path, clear keys): it goes, with them: %s', async (_way, boxes) => {
    const t = rig()
    t.known()
    for (const box of boxes) t.put(PHONE, box)
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual([`${boxes.at(-1)}describe this`]))
    expect(t.verdicts()).toEqual(['hold · own'])
    t.controller.forget('s1')
  })

  it('a person\'s letter beside a marked put: it waits, logged typed', async () => {
    const t = rig()
    t.known()
    t.put(PHONE, '[Image #1] ')
    t.controller.personTyped('h1')
    t.run.box = '[Image #1] w'
    t.send('describe this', PHONE)
    await t.waited()
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  // A person's Cmd-V picture in a Desktop tile, a write guest's, or an older phone's: an upload with no mark, told as a person's
  // key (core/main.ts `onUnmarkedPut`). The phone's message must not take it in as its own.
  it('the app\'s put, then an upload with no mark: the next marked message waits, logged typed', async () => {
    const t = rig()
    t.known()
    t.put(PHONE, '[Image #1] ')
    t.controller.personTyped('h1')
    t.run.box = '[Image #1] [Image #2] '
    t.send('describe this', PHONE)
    await t.waited()
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  it('another client\'s marked put: it waits, logged other', async () => {
    const t = rig()
    t.known()
    t.put(DESKTOP, '[Image #1] ')
    t.send('describe this', PHONE)
    await t.waited()
    expect(t.verdicts()).toEqual(['hold · other'])
    t.controller.forget('s1')
  })

  // Its key is its paired identity (backendSocket.ts `clientKey`), the same over every link it opens.
  it('a dropped link between the picture and the words, the same client on a new connection: it goes', async () => {
    const t = rig()
    t.known()
    t.put(PHONE, '[Image #1] ')
    // The link drops; the phone opens its stream again and puts its words' path.
    t.put(PHONE, '[Image #1] /Users/someone/notes.md ')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['[Image #1] /Users/someone/notes.md describe this']))
    expect(t.verdicts()).toEqual(['hold · own'])
    t.controller.forget('s1')
  })

  it('the app closed and opened again in between: it goes', async () => {
    const t = rig()
    t.known()
    t.put(PHONE, '[Image #1] ')
    // Closed and opened again: nothing of the box changed, and the record is the computer's, not the app's.
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['[Image #1] describe this']))
    expect(t.verdicts()).toEqual(['hold · own'])
    t.controller.forget('s1')
  })

  it('a draft no Harness window saw, nothing marked: it waits', async () => {
    const t = rig()
    t.known()
    t.run.box = 'half a thought'
    t.send('describe this', PHONE)
    await t.waited()
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  it('no marksPuts: typed as today, logged unsaid, once a message', async () => {
    const t = rig()
    t.known()
    t.run.box = 'half a thought '
    t.send('one')
    await vi.waitFor(() => expect(t.written).toEqual(['half a thought one']))
    t.controller.onTurnStarted('s1', 'half a thought one')
    t.controller.onTurnEnded('s1')
    t.run.box = 'more '
    t.send('two')
    await vi.waitFor(() => expect(t.written).toEqual(['half a thought one', 'more two']))
    expect(t.holds).toEqual([undefined, undefined])
    expect(t.verdicts()).toEqual(['hold · unsaid', 'hold · unsaid'])
    t.controller.forget('s1')
  })

  it.each<[string, (t: ReturnType<typeof rig>) => Promise<void>]>([
    // A marked message's write read it empty in the lock, and was not typed: the Desktop had cleared its own picture.
    ['the box read empty', async (t) => {
      t.put(DESKTOP, '')
      t.run.refuse = true
      t.send('first', PHONE)
      await vi.waitFor(() => expect(t.holds).toEqual(['person']))
    }],
    // An older app's message took the Desktop's picture with it.
    ['a message\'s Enter in', async (t) => {
      t.send('from an older app')
      await vi.waitFor(() => expect(t.written).toEqual(['[Image #1] from an older app']))
      t.written.length = 0
    }],
    // The person sent it from the Desktop's terminal.
    ['a turn started', async (t) => {
      t.controller.personTyped('h1')
      t.run.box = ''
      t.controller.onTurnStarted('s1', '[Image #1] ')
      t.controller.onTurnEnded('s1')
    }],
  ])('the box read empty, or a message\'s Enter in, or a turn started: the record starts again: %s', async (_what, again) => {
    const t = rig()
    t.known()
    t.put(DESKTOP, '[Image #1] ')
    await again(t)
    t.put(PHONE, '[Image #2] ')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['[Image #2] describe this']))
    expect(t.verdicts().filter((line) => line !== 'hold · unsaid')).toEqual(['hold · own'])
    t.controller.forget('s1')
  })

  // A message the engine queued takes its turn later: the box was emptied at its Enter, and what came in since is not its turn's.
  it('a queued app message\'s turn starting keeps a draft typed after it: the next marked message waits, logged typed', async () => {
    const t = rig('agy')
    t.known()
    t.controller.setTurnOpen('s1', true)
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests']))
    // The person half types in the terminal while agy holds it queued; agy then takes it as its next turn.
    t.controller.personTyped('h1')
    t.run.box = 'half a thought '
    t.controller.onTurnEnded('s1')
    t.controller.onTurnStarted('s1', 'look at the tests')
    t.put(PHONE, 'half a thought [Image #1] ')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.outcomes.at(-1)).toBe('held'))
    expect(t.written).toEqual(['look at the tests'])
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  it('a put between a message\'s Enter and its turn\'s start stays the app\'s own', async () => {
    const t = rig()
    t.known()
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests']))
    t.put(PHONE, '[Image #1] ')
    t.controller.onTurnStarted('s1', 'look at the tests')
    t.controller.onTurnEnded('s1')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests', '[Image #1] describe this']))
    expect(t.verdicts()).toEqual(['hold · own'])
    t.controller.forget('s1')
  })

  // A put is told as it is handed over, and takes no pane lock: one told while a message is written may land after its Enter.
  it('a put told while a message is being written is kept: another client\'s stays other', async () => {
    const t = rig()
    t.known()
    t.run.during = () => { t.controller.appPut('h1', DESKTOP) }
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests']))
    // The Desktop's picture landed after that Enter.
    t.run.box = '[Image #1] '
    t.controller.onTurnStarted('s1', 'look at the tests')
    t.controller.onTurnEnded('s1')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.outcomes.at(-1)).toBe('held'))
    expect(t.verdicts()).toEqual(['hold · other'])
    t.controller.forget('s1')
  })

  // An engine typed into between turns gives way to a turn begun while a message waits, and the message is written again after it.
  it('a message that gave way logs its verdict once', async () => {
    let turned = false
    const t = rig('commandcode', () => {
      if (turned) return
      turned = true
      // The person sent their draft from the terminal, and began another there.
      t.controller.onTurnStarted('s1', 'my own words')
    })
    t.known()
    t.run.box = 'half a thought'
    t.send('describe this', PHONE)
    // Its write ended, given way, as the turn began.
    await vi.waitFor(() => { expect(t.holds).toHaveLength(1); expect(t.controller.waitsForPane('s1')).toBe(false) })
    t.controller.onTurnEnded('s1')
    await vi.waitFor(() => expect(t.outcomes).toEqual(['held']))
    expect(t.written).toEqual([])
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })
  // Claude Code records a queued prompt inside an envelope of its own (engines/claude/submission.ts): unwrapped, it is that
  // message's own turn, whose Enter emptied the box already.
  it('claude: a queued app message recorded wrapped keeps a draft typed after it: the next marked message waits', async () => {
    const t = rig('claude')
    t.known()
    t.controller.setTurnOpen('s1', true)
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests']))
    t.controller.personTyped('h1')
    t.run.box = 'half a thought '
    t.controller.onTurnEnded('s1')
    t.controller.onTurnStarted('s1', '<pasted_content id="5e1f">\nlook at the tests\n</pasted_content id="5e1f">')
    t.put(PHONE, 'half a thought [Image #1] ')
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.outcomes.at(-1)).toBe('held'))
    expect(t.written).toEqual(['look at the tests'])
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  // Its last try read no box: the puts told since an earlier try's read went in with it, and none is kept as told after it.
  it('a message that waited once, then went by a box not read, keeps no puts of its own', async () => {
    let once = true
    const t = rig('claude', () => {
      if (!once) return
      once = false
      t.controller.appPut('h1', PHONE)
      t.run.unread = true
    })
    t.known()
    t.controller.personTyped('h1')
    t.run.box = 'half a thought '
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['half a thought look at the tests']))
    t.run.unread = false
    t.run.box = '[Image #1] '
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.outcomes.at(-1)).toBe('held'))
    expect(t.verdicts()).toEqual(['hold · typed', 'hold · typed'])
    t.controller.forget('s1')
  })
  /** The engine's reading of a turn's record, answered only when the test says, each in turn. */
  const lateEchoes = () => {
    const answers: Array<() => void> = []
    const echo: SubmissionReader['echo'] = (session, recorded) => new Promise((resolve) => { answers.push(() => resolve(inlineSubmission.echo(session, recorded))) })
    return { answers, submission: { ...inlineSubmission, echo } }
  }
  const wrapped = (prompt: string) => `<pasted_content id="5e1f">\n${prompt}\n</pasted_content id="5e1f">`

  it('a late echo does not bring back an older turn\'s own words', async () => {
    const { answers, submission } = lateEchoes()
    const t = rig('claude', () => {}, submission)
    t.known()
    t.send('look at the tests', PHONE)
    await vi.waitFor(() => expect(t.written).toEqual(['look at the tests']))
    t.controller.onTurnStarted('s1', wrapped('look at the tests'))
    t.controller.onTurnEnded('s1')
    // The person's own turn, typed by hand, before the first record is read.
    t.controller.onTurnStarted('s1', 'something else')
    t.controller.onTurnEnded('s1')
    // The earlier ask's turn, the app's message's and the person's: each record asked once.
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    for (const answer of answers) answer()
    // Those words in the box again, by the person's hand: not the app's own any more.
    t.run.box = 'look at the tests'
    t.send('describe this', PHONE)
    await vi.waitFor(() => expect(t.outcomes.at(-1)).toBe('held'))
    expect(t.verdicts()).toEqual(['hold · typed'])
    t.controller.forget('s1')
  })

  // The look at a turn seen during the write waits for the engine's reading after its paste; its own turn may start meanwhile.
  it('a turn of its own seen while an earlier turn\'s record is read after its paste: it is told started', async () => {
    const { answers, submission } = lateEchoes()
    const t = rig('claude', () => {}, submission)
    t.known()
    t.run.during = () => { t.controller.onTurnStarted('s1', 'an earlier queued ask') }
    t.send('look at the tests', PHONE)
    // The earlier ask's turn, the one seen during the write, and that one again after the paste.
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    t.controller.onTurnStarted('s1', 'look at the tests')
    for (const answer of answers) answer()
    await vi.waitFor(() => expect(t.outcomes).toEqual(['started']))
    t.controller.forget('s1')
  })
})
