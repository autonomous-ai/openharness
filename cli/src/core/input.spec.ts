import { createHash } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { shortPane } from '../testing/shortPane.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { sourceFiles } from '../testing/sourceFiles.js'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AutonomousDeviceInput, type DeviceInputDeps } from './deviceInput.js'
import { MoveGate } from '../lib/hostMove/gate.js'
import { paneServers } from '../lib/paneServers.js'
import type { RegisteredSession } from '../lib/registry.js'
import { ANSWER_WITHIN_MS, STOPPED_FIRST, type MessageOutcome, type SessionInputDelivery } from '../lib/sessionInput.js'
import type { CloudResult } from './api.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalActionRejected, terminalEnterWithheld,
  type ProcessIdentity, type SubmitOptions, type TerminalActionResult, type TerminalPaneRead, type TerminalRuntimeRef } from '../lib/terminalTypes.js'
import type { TerminalBackend } from '../lib/terminalBackend.js'
import { TerminalBackendCoordinator } from '../lib/terminalBackendCoordinator.js'
import { terminalRouteKey } from '../lib/terminalRuntime.js'
import { createTerminalControl } from './terminals/control.js'
import type { SubmissionPolicy, SubmissionReading } from '../engines/facets/submission.js'
import type { ScreenReading } from '../engines/facets/screen.js'
import { withPictures } from '../engines/kit/submission.js'
import { writePictured } from '../lib/messagePictures.js'
import { CLAUDE_REWIND_LIST, CODEX_BROWSING_SCROLLBACK } from '../lib/__fixtures__/rewindPickers.js'
import { createCloudMessage, createInput, createKeyRequest, createMessageRequest, deviceInputDeps, messageWriter, sessionInputDeps, type InputDeps, type KeyRequestDeps } from './input.js'
import { createShortTurnGuard } from './turns/shortTurnGuard.js'
import { createScreens } from './engines/screens.js'
import { createSubmissions } from './engines/submissions.js'
import { LeftInBox } from './leftInBox.js'
import { screenFor } from '../engines/screens.js'
import { readerEngine } from '../engines/worker/protocol.js'
import { agentStarting } from '../lib/agentFrame.js'
import { messageStillWaitsText, wordsBehindText } from '../lib/messageHolds.js'
import { RegistryPersistenceUnavailable } from '../lib/registryPersistence.js'

// The writer's own call, keys, looks and guards, as it lends them to its pictures (#6162).
vi.mock('../lib/messagePictures.js', async (actual) => {
  const pictures = await actual<typeof import('../lib/messagePictures.js')>()
  return { ...pictures, writePictured: vi.fn(pictures.writePictured) }
})

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const fixture = (name: string) => readFileSync(new URL(`../lib/__fixtures__/${name}`, import.meta.url), 'utf8')
/** Claude Code asking to run a command, and Command Code the same: the Enter behind a paste approves. */
const CLAUDE_PERMISSION = fixture('permission-claude.txt')
const COMMANDCODE_PERMISSION = fixture('permission-commandcode.txt')
/** A Claude Code composer that is empty and idle: ready for a team write. */
const READY_PANE = '────────────\n❯\n────────────\n  ? for shortcuts'

const agents = new Map<string, RegisteredSession>([
  ['a1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
  ['cx', { agentId: 'cx', sessionId: 'cx-s', engine: 'codex' } as RegisteredSession],
  ['s1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
  ['cc', { agentId: 'cc', sessionId: 'cc-s', engine: 'commandcode' } as RegisteredSession],
  ['oc', { agentId: 'oc', sessionId: 'agent:main:oc', engine: 'openclaw' } as RegisteredSession],
  ['cc-new', { agentId: 'cc-new', sessionId: '', engine: 'commandcode' } as RegisteredSession],
  ['cc-none', { agentId: 'cc-none', sessionId: 'cc-none-s', engine: 'commandcode' } as RegisteredSession],
])

function deps(over: Partial<InputDeps> = {}) {
  const calls: string[] = []
  const device = {
    delivery: vi.fn((event: SessionInputDelivery) => { calls.push(`device delivery ${event.deliveryId}`) }),
    inputDispatched: vi.fn(),
    inputStatus: vi.fn(),
    agentGone: vi.fn(),
  }
  const normalizer = { openTurn: vi.fn(async (sessionId: string, text: string) => sessionId === 'cc-s' ? [{ type: 'turn_started', text }] as never[] : []) }
  let pane: string | null = READY_PANE
  const base: InputDeps = {
    readScreen: readInlineScreen,
    submission: inlineSubmission,
    resolve: (id) => agents.get(id),
    byAgent: (agentId) => agents.get(agentId),
    terminal: {
      captureTerminal: vi.fn(async () => pane),
      captureSized: async () => (pane === null ? null : { text: pane }),
      validateTerminal: vi.fn(async () => true),
      terminalGone: async () => false,
      submitTerminalAction: vi.fn(async (id: string, text: string) => { calls.push(`submit ${id} ${text}`); return ok }),
      keyTerminalAction: vi.fn(async (id: string, key: string) => { calls.push(`key ${id} ${key}`); return ok }),
      pinTerminalControl: vi.fn(() => () => { calls.push('unpin') }),
      terminalShell: async () => 'unknown',
    },
    deliveries: {
      settled: vi.fn((event: SessionInputDelivery) => { calls.push(`delivery settled ${event.deliveryId}`) }),
      canWrite: vi.fn(() => true),
    },
    device: () => device,
    clients: { send: vi.fn(), sendCommander: vi.fn() },
    agentIdFor: (sessionId) => agents.get(sessionId)?.agentId ?? sessionId,
    openTurn: normalizer.openTurn,
    emit: vi.fn(),
    markWordsInBox: vi.fn(),
    ...over,
  }
  return { deps: base, calls, device, normalizer, setPane: (next: string | null) => { pane = next } }
}

/** A device pane lock that runs each write at once and remembers whose pane it was. */
const lock = (calls: string[]): Pick<AutonomousDeviceInput, 'legacyWrite'> => ({
  legacyWrite: <T,>(id: string, write: () => Promise<T>): Promise<T> => {
    calls.push(`lock ${id}`)
    return write()
  },
})

const delivery = (deliveryId: string) => ({ deliveryId }) as unknown as SessionInputDelivery

describe('the session input controller\'s dependencies', () => {
  afterEach(() => vi.restoreAllMocks())

  it('finds a session and checks its pane through what it was given', async () => {
    const { deps: given } = deps()
    const wired = sessionInputDeps(given, () => lock([]))
    expect(wired.getSession('s1')?.agentId).toBe('a1')
    expect(wired.validateRuntime).toBe(given.terminal.validateTerminal)
    expect(wired.capture).toBe(given.terminal.captureTerminal)
    expect(await wired.beforeTeamWrite!(agents.get('a1')!)).toBeNull()
  })

  it('holds an automatic write to an agent the short-turn guard holds, without reading its pane, until the hold ends', async () => {
    let at = 0
    const shortTurns = createShortTurnGuard({ now: () => at, log: () => {} })
    for (let i = 0; i < 10; i++) { shortTurns.started('s1', 'a1'); at += 1_000; shortTurns.ended('s1') }
    const { deps: given } = deps({ shortTurns })
    const wired = sessionInputDeps(given, () => lock([]))
    expect(await wired.beforeTeamWrite!(agents.get('a1')!, 'team:service:messages:d1')).toBe('team_waiting_control')
    expect(given.terminal.captureTerminal).not.toHaveBeenCalled()
    expect(await wired.beforeTeamWrite!(agents.get('cx')!, 'team:service:messages:d2')).toBeNull()
    at += 30_000
    expect(await wired.beforeTeamWrite!(agents.get('a1')!, 'team:service:messages:d1')).toBeNull()
  })

  it('asks whether an engine\'s reader is starting, and tells the app a message waits for it', async () => {
    const starting = Promise.resolve(true)
    const { deps: given } = deps({ engineStarting: (engine) => engine === 'claude' ? starting : null })
    const wired = sessionInputDeps(given, () => lock([]))
    expect(wired.engineStarting!({ ...agents.get('a1')!, engine: 'claude' })).toBe(starting)
    expect(wired.engineStarting!({ ...agents.get('a1')!, engine: 'codex' })).toBeNull()
    expect(sessionInputDeps(deps().deps, () => lock([])).engineStarting!(agents.get('a1')!)).toBeNull()
    const sync = vi.fn()
    sessionInputDeps(deps({ sync }).deps, () => lock([])).onWaitChanged!('a1')
    expect(sync).toHaveBeenCalledWith('a1')
    sessionInputDeps(deps().deps, () => lock([])).onWaitChanged!('a1')
    wired.onWaiting!('s1', 'engine_starting')
    expect(given.clients.send).toHaveBeenCalledWith({ type: 'message_waiting', agentId: 'a1', dbSessionId: 's1', payload: { reason: 'engine_starting' } })
  })

  it('moves a first task back to wait on its row and back to typed, and lets it go once a turn took it, through what it was given', async () => {
    const untype = vi.fn(async () => true)
    const retype = vi.fn(async (agentId: string) => agentId === 'oc' ? 'Say hello' : null)
    const taken = vi.fn(async () => true)
    const sync = vi.fn()
    const wired = sessionInputDeps(deps({ firstTask: { untype, retype, taken }, sync }).deps, () => lock([]))
    expect(await wired.untypeFirstTask!('oc', 'Say hello')).toBe(true)
    // Typed again only as the controller asked for it: another task, or none, is not its own.
    expect(await wired.retypeFirstTask!('oc', 'Say hello')).toBe(true)
    expect(await wired.retypeFirstTask!('oc', 'Say goodbye')).toBe(false)
    expect(await wired.retypeFirstTask!('a1', 'Say hello')).toBe(false)
    wired.onFirstTaskTaken!('oc')
    await vi.waitFor(() => expect(sync).toHaveBeenCalledWith('oc'))
    expect(untype.mock.calls).toEqual([['oc', 'Say hello']])
    expect(taken.mock.calls).toEqual([['oc']])
    const none = sessionInputDeps(deps().deps, () => lock([]))
    expect('untypeFirstTask' in none || 'retypeFirstTask' in none || 'onFirstTaskTaken' in none).toBe(false)
  })

  it('pushes the agent only once its row let a taken first task go, and says why it kept one', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const sync = vi.fn()
    const taken = vi.fn<(agentId: string) => Promise<boolean>>()
    taken.mockResolvedValueOnce(false).mockRejectedValueOnce(new TypeError('disk full'))
    const wired = sessionInputDeps(deps({ firstTask: { untype: vi.fn(), retype: vi.fn(), taken }, sync }).deps, () => lock([]))
    wired.onFirstTaskTaken!('oc')
    wired.onFirstTaskTaken!('oc')
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('[agent] oc first task typed kept · TypeError'))
    expect(sync).not.toHaveBeenCalled()
    // With no windows to push to, nothing is pushed.
    taken.mockResolvedValueOnce(true)
    sessionInputDeps(deps({ firstTask: { untype: vi.fn(), retype: vi.fn(), taken } }).deps, () => lock([])).onFirstTaskTaken!('oc')
    await vi.waitFor(() => expect(taken).toHaveBeenCalledTimes(3))
  })

  it('reads the prompt of a session\'s last turn from its transcript, when it was given the reader, and none otherwise', async () => {
    const lastTurn = vi.fn(async (sessionId: string) => sessionId === 's1' ? { userMessage: 'hello', assistantText: 'hi' } : null)
    const wired = sessionInputDeps(deps({ lastTurn }).deps, () => lock([]))
    expect(await wired.readLastPrompt!(agents.get('a1')!)).toBe('hello')
    expect(lastTurn).toHaveBeenCalledExactlyOnceWith('s1')
    expect(await wired.readLastPrompt!(agents.get('cx')!)).toBeNull()
    expect('readLastPrompt' in sessionInputDeps(deps().deps, () => lock([]))).toBe(false)
  })

  it('hands the controller the move gate when it was given one, and none otherwise', () => {
    const { deps: given } = deps()
    expect('moveGate' in sessionInputDeps(given, () => lock([]))).toBe(false)
    const moveGate = { held: () => false } as unknown as NonNullable<InputDeps['moveGate']>
    expect(sessionInputDeps({ ...given, moveGate }, () => lock([])).moveGate).toBe(moveGate)
  })

  it('tells the device of a delivery first, then its caller; its caller alone without a device', () => {
    const one = deps()
    sessionInputDeps(one.deps, () => lock([])).onDelivery!(delivery('d1'))
    expect(one.calls).toEqual(['device delivery d1', 'delivery settled d1'])
    const two = deps({ device: () => undefined })
    sessionInputDeps(two.deps, () => lock([])).onDelivery!(delivery('d2'))
    expect(two.calls).toEqual(['delivery settled d2'])
  })

  it('tells the caller of a delivery though the device\'s listener throws, and logs no more than the kind', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const one = deps()
    const { deps: given } = deps({ device: () => ({ ...one.deps.device()!, delivery: () => { throw new TypeError('words nobody may log') } }), deliveries: one.deps.deliveries })
    sessionInputDeps(given, () => lock([])).onDelivery!({ ...delivery('d1'), sessionId: 'a1' })
    expect(one.calls).toEqual(['delivery settled d1'])
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^\[inject\] \S+ delivery not told to the device · TypeError$/)]])
  })

  it('writes and keys through the device\'s pane lock', async () => {
    const { deps: given, calls } = deps()
    const wired = sessionInputDeps(given, () => lock(calls))
    expect(await wired.inject('a1', 'hello')).toBe(ok)
    expect(await wired.sendKey('a1', 'enter')).toBe(ok)
    expect(calls).toEqual(['lock a1', 'submit a1 hello', 'lock a1', 'key a1 enter'])
  })

  it('types a message only into a pane it has read in the pane\'s lock and found ready for one', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    run.setPane(CLAUDE_PERMISSION)
    expect(await wired.inject('a1', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'permission_open' })
    run.setPane(CLAUDE_REWIND_LIST)
    expect(await wired.inject('a1', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'rewind_picker_open' })
    run.setPane(CODEX_BROWSING_SCROLLBACK)
    expect(await wired.inject('cx', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'rewind_picker_open' })
    run.setPane(COMMANDCODE_PERMISSION)
    expect(await wired.inject('cc', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'permission_open' })
    // Nothing written, each read inside the lock.
    expect(run.calls).toEqual(['lock a1', 'lock a1', 'lock cx', 'lock cc'])
    // Claude Code's and Codex's panes are typed into only when read and their composer is on screen; another
    // engine's pane that cannot be read is written as before; an agent that is not there, not at all.
    run.setPane(null)
    expect(await wired.inject('cx', 'hi')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'screen_unreadable' })
    expect(await wired.inject('cc', 'hi')).toBe(ok)
    run.setPane('✻ Welcome to Claude Code')
    expect(await wired.inject('a1', 'hi')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'prompt_hidden' })
    run.setPane(READY_PANE)
    expect(await wired.inject('a1', 'hi')).toBe(ok)
    expect(await wired.inject('nobody', 'hi')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'terminal agent is unavailable' })
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit cc hi', 'submit a1 hi'])
  })

  // Found in review: typed into an OpenClaw pane whose history had not loaded, a message was refused back into its input
  // box, where nothing sent it.
  it('types an OpenClaw message only into a pane ready to send it with an empty box, and says why not', async () => {
    const openclawPane = (name: string) => readFileSync(new URL(`../engines/openclaw/__fixtures__/${name}`, import.meta.url), 'utf8')
    const notReady = { state: 'failed', dispatch: 'not_started', reason: 'openclaw_not_ready' }
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    for (const pane of ['screen-history-failed.txt', 'screen-history-refused.txt', 'screen-starting-up.txt', 'screen-sending.txt', 'screen-no-gateway.txt']) {
      run.setPane(openclawPane(pane))
      expect(await wired.inject('oc', 'hi'), pane).toEqual(notReady)
    }
    run.setPane(null)
    expect(await wired.inject('oc', 'hi')).toEqual(notReady)
    const unread = deps({ readScreen: async () => null })
    expect(await sessionInputDeps(unread.deps, () => lock([])).inject('oc', 'hi')).toEqual(notReady)
    run.setPane(openclawPane('screen-plain.txt'))
    expect(await wired.inject('oc', 'hi')).toBe(ok)
    expect([...run.calls, ...unread.calls].filter((call) => call.startsWith('submit'))).toEqual(['submit oc hi'])
  })

  // Found end to end (e2e/openclawShow.e2e.ts rows 4 and 5): a pane whose history failed to load can send no message, and
  // only `/session` loads it again; held back as a message is, the binding pass's `/session` was never typed.
  it('types an OpenClaw pane\'s own command into a pane that cannot send yet, only with an empty box, while a message waits', async () => {
    vi.useFakeTimers()
    try {
      const openclawPane = (name: string) => readFileSync(new URL(`../engines/openclaw/__fixtures__/${name}`, import.meta.url), 'utf8')
      const command = '/session agent:main:oc'
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = deps()
      const { input, submitAgent } = createInput(run.deps)
      const typed = () => run.calls.filter((call) => call.startsWith('submit'))
      run.setPane(openclawPane('screen-history-failed.txt'))
      submitAgent('oc', 'hi')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(typed()).toEqual([])
      // Text in the box, the person's or a message OpenClaw refused, would go with the command's Enter; a pane not read
      // may hold some.
      for (const pane of [openclawPane('screen-history-refused.txt'), null]) {
        run.setPane(pane)
        expect(await input.typeCommand('oc', command)).toBe('refused')
      }
      const unread = createInput(deps({ readScreen: async () => null }).deps)
      expect(await unread.input.typeCommand('oc', command)).toBe('refused')
      run.setPane(openclawPane('screen-history-failed.txt'))
      expect(await input.typeCommand('oc', command)).toBe('typed')
      expect(typed()).toEqual([`submit oc ${command}`])
      run.setPane(openclawPane('screen-plain.txt'))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed()).toEqual([`submit oc ${command}`, 'submit oc hi'])
      input.forget('oc')
    } finally { vi.useRealTimers() }
  })

  it('reads the pane after its engine has answered, so a dialog opened during the wait is seen', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const order: string[] = []
    // The check that waits for the engine (a probe timed out, a restart recording its engine), and a
    // permission prompt that opens while it waits.
    vi.mocked(run.deps.terminal.validateTerminal).mockImplementation(async () => { order.push('validate'); run.setPane(CLAUDE_PERMISSION); return true })
    vi.mocked(run.deps.terminal.captureTerminal).mockImplementation(async () => { order.push('capture'); return CLAUDE_PERMISSION })
    expect(await wired.inject('a1', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'permission_open' })
    expect(order).toEqual(['validate', 'capture'])
    // No engine there: refused as a lease is, which the controller asks again, and the pane is not read.
    vi.mocked(run.deps.terminal.validateTerminal).mockImplementation(async () => false)
    order.length = 0
    expect(await wired.inject('a1', 'hello')).toEqual({ state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED })
    expect(order).toEqual([])
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
  })

  // A restart waits for what is being typed, and stops the engine then: a message that began meanwhile went with it (#6398).
  it('begins no message while its agent takes none, a delivery\'s and a teammate\'s neither, and finishes the one it began', async () => {
    let takes = false
    const run = deps({ begins: (agentId) => agentId !== 'a1' || takes }), wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const refused = { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }
    expect(await wired.inject('a1', 'hello')).toEqual(refused)
    expect(await wired.inject('a1', 'hello', 'delivery')).toEqual(refused)
    expect(await wired.injectTeam!('a1', 'hello', 'team:1')).toEqual(refused)
    expect(run.deps.terminal.captureTerminal).not.toHaveBeenCalled()
    takes = true
    vi.mocked(run.deps.terminal.captureTerminal).mockImplementation(async () => { takes = false; return READY_PANE })
    expect(await wired.inject('a1', 'hello')).toEqual(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 hello'])
  })

  // Codex on Windows takes a paste as keys, and an Enter too soon became a newline in it, stuck in the composer (lib/pasteOnScreen.ts).
  it.each([
    ['once the paste shows and has stopped changing', [{ draft: false, screen: 'empty' }, { draft: true, screen: 'pasted' }, { draft: true, screen: 'pasted' }], false],
    ['anyway at its limit, and says so', [{ draft: false, screen: 'empty' }], true],
  ])('on Windows, presses Codex\'s Enter %s', async (_name, panes, warned) => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    agents.set('c1', { ...agents.get('a1')!, agentId: 'c1', engine: 'codex' })
    let read = 0, entered = false
    const write = messageWriter({
      submission: inlineSubmission,
      readScreen: vi.fn(async (_session: unknown, capture: string | null) => ({ messageHold: null, pane: { draft: capture === 'pasted' } })) as unknown as InputDeps['readScreen'],
      resolve: (id) => agents.get(id),
      terminal: {
        validateTerminal: vi.fn(async () => true),
        captureTerminal: vi.fn(async () => panes[Math.min(read++, panes.length - 1)]!.screen),
        submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
          expect(await options!.beforeEnter!()).toBeNull()
          entered = true
          return ok
        }),
      } as unknown as InputDeps['terminal'],
    })
    vi.useFakeTimers()
    try {
      const written = write('c1', 'a long message')
      await vi.advanceTimersByTimeAsync(10_000)
      await written
    } finally {
      vi.useRealTimers()
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      agents.delete('c1')
    }
    expect(entered).toBe(true)
    expect(warn.mock.calls.some(([line]) => String(line).includes('did not show in its composer'))).toBe(warned)
    warn.mockRestore()
  })

  it('reads the pane again right before the Enter, and gives the reason not to press it, a popup of the message\'s own aside', async () => {
    const screens = [READY_PANE, CLAUDE_PERMISSION, READY_PANE, null, READY_PANE, READY_PANE, `────────────\n❯ /mo\n────────────\n  /model   Set the AI model`]
    const answers: Array<string | null> = []
    const write = messageWriter({ submission: inlineSubmission, readScreen: deps().deps.readScreen,
      resolve: (id) => agents.get(id),
      terminal: {
        validateTerminal: vi.fn(async () => true),
        captureTerminal: vi.fn(async () => screens.shift() ?? null),
        submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
          answers.push(await options!.beforeEnter!())
          return ok
        }),
      } as unknown as InputDeps['terminal'],
    })
    vi.useFakeTimers()
    try {
      for (let i = 0; i < 3; i++) {
        const written = write('a1', 'hello')
        await vi.advanceTimersByTimeAsync(1_000)
        await written
      }
    } finally { vi.useRealTimers() }
    // A permission prompt opened between the paste and the Enter; the pane unread once, then the composer;
    // the message's own `/mo`.
    expect(answers).toEqual(['permission_open', null, null])
  })

  // Claude Code's permission opened over the message being typed (2.1.358, #6173): it draws the dialog over the box, says that
  // keys go into the box, and the box holds the message. Its Enter goes in as before; over anything else in the box, a
  // person's draft, none does; and over a draft, nothing is typed.
  it('presses the Enter of its own message under a dialog over it, never of a box holding anything else, and types nothing over a draft', async () => {
    const overDraft = readFileSync(new URL('../engines/claude/__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8')
    const answers: Array<string | null> = []
    const writing = (screens: string[]) => messageWriter({ submission: inlineSubmission, readScreen: deps().deps.readScreen,
      resolve: (id) => agents.get(id),
      terminal: {
        validateTerminal: vi.fn(async () => true),
        captureTerminal: vi.fn(async () => screens.length > 1 ? screens.shift()! : screens[0]!),
        submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
          answers.push(await options!.beforeEnter!())
          return ok
        }),
      } as unknown as InputDeps['terminal'],
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      for (const text of ['half a made-up sentence', 'another message']) {
        const written = writing([READY_PANE, overDraft])('a1', text)
        await vi.advanceTimersByTimeAsync(5_000)
        await written
      }
      const held = writing([overDraft])('a1', 'half a made-up sentence')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await held).toMatchObject({ dispatch: 'not_started', reason: 'draft_open' })
    } finally { vi.useRealTimers() }
    expect(answers).toEqual([null, 'draft_open'])
  })

  // A long message is drawn as its label, or capped to its last rows: the box can be no one else's where it read empty before
  // the paste, so its Enter goes in too; over a box that held words before, a person's capped draft too, it is held (#6173).
  it('presses the Enter of its own long or capped message under a dialog over it, where the box was empty before', async () => {
    const fixture = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const over = fixture('draft-permission-2.1.358-80x24')
    const long = Array.from({ length: 30 }, (_, index) => `line ${index + 1} of a long message`).join('\n')
    const labelled = over.replace('half a made-up sentence', '[Pasted text #1 +29 lines]')
    const rows = over.split('\n'), rule = rows.findLastIndex((row) => /^❯/.test(stripVTControlCharacters(row))) - 1
    const cappedBox = fixture('capped-draft-2.1.339-100x27').split('\n')
    const top = cappedBox.findIndex((row) => /^─{3,} ↑ \d+ more ─{3,}/.test(stripVTControlCharacters(row).trimEnd()))
    const bottom = cappedBox.findIndex((row, index) => index > top && /^─{3,}\s*$/.test(stripVTControlCharacters(row)))
    const capped = [...rows.slice(0, rule), ...cappedBox.slice(top)].join('\n')
    const tail = cappedBox.slice(top + 1, bottom).map((row) => stripVTControlCharacters(row).trim()).join(' ')
    const answers: Array<string | null> = []
    const writing = (screens: string[]) => messageWriter({ submission: inlineSubmission, readScreen: deps().deps.readScreen,
      resolve: (id) => agents.get(id),
      terminal: {
        validateTerminal: vi.fn(async () => true),
        captureTerminal: vi.fn(async () => screens.length > 1 ? screens.shift()! : screens[0]!),
        submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
          answers.push(await options!.beforeEnter!())
          return ok
        }),
      } as unknown as InputDeps['terminal'],
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      for (const [before, screen, text] of [[READY_PANE, labelled, long], [READY_PANE, capped, `The start of it. ${tail}`],
        [`────────────\n❯ my own words\n────────────`, labelled, long], [fixture('capped-draft-2.1.339-100x27'), labelled, long]] as const) {
        const written = writing([before, screen])('a1', text)
        await vi.advanceTimersByTimeAsync(5_000)
        await written
      }
    } finally { vi.useRealTimers() }
    expect(answers).toEqual([null, null, 'draft_open', 'draft_open'])
  })

  it('hands the pane as it read it to the question watcher right before typing a prompt, and not when it holds the prompt', async () => {
    const order: string[] = []
    const promptTyped = vi.fn((session: { agentId: string }, capture: string | null) => { order.push(`prompt ${session.agentId} ${capture === READY_PANE}`) })
    const screens = [READY_PANE, CLAUDE_PERMISSION]
    const write = messageWriter({ submission: inlineSubmission, readScreen: deps().deps.readScreen,
      resolve: (id) => agents.get(id),
      terminal: {
        validateTerminal: vi.fn(async () => true),
        captureTerminal: vi.fn(async () => screens.shift() ?? READY_PANE),
        submitTerminalAction: vi.fn(async () => { order.push('submit'); return ok }),
      } as unknown as InputDeps['terminal'],
      promptTyped,
    })
    expect(await write('a1', 'hello')).toBe(ok)
    // Before the paste: the turn the prompt starts is seen to start only later.
    expect(order).toEqual(['prompt a1 true', 'submit'])
    // A permission prompt on the pane: nothing typed, nothing said.
    expect(await write('a1', 'hello')).toMatchObject({ dispatch: 'not_started', reason: 'permission_open' })
    expect(promptTyped).toHaveBeenCalledTimes(1)
  })

  it('holds the Enter back when the pane cannot be read for three seconds, or shows no composer that long', async () => {
    for (const screen of [null, '✻ Welcome to Claude Code\n> SECRET-SCREEN-MARKER']) {
      let reads = 0
      const answers: Array<string | null> = []
      const write = messageWriter({ submission: inlineSubmission, readScreen: deps().deps.readScreen,
        resolve: (id) => agents.get(id),
        terminal: {
          validateTerminal: vi.fn(async () => true),
          captureTerminal: vi.fn(async () => (reads++ === 0 ? READY_PANE : screen)),
          submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
            answers.push(await options!.beforeEnter!())
            return ok
          }),
        } as unknown as InputDeps['terminal'],
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.useFakeTimers()
      try {
        const written = write('a1', 'hello')
        await vi.advanceTimersByTimeAsync(5_000)
        await written
      } finally { vi.useRealTimers() }
      expect(answers).toEqual([screen === null ? 'screen_unreadable' : 'prompt_hidden'])
      expect(reads).toBe(13)
      // The screen holds what the person typed: the log says its size, never its words.
      const said = screen === null ? 'unread' : '2 rows, 47 chars'
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[inject] a1 Enter held · ${answers[0]} · screen ${said}`))
      expect(warn.mock.calls.flat().join('\n')).not.toContain('SECRET')
      warn.mockRestore()
    }
  })

  it('presses the Enter of a message typed while its engine started once it binds its first conversation, and under no other change', async () => {
    // An engine draws its composer before its first hook binds the conversation: a message typed in that gap
    // finds its record rebuilt by the Enter. The screen is read under the record as it now stands only when it
    // is that launch, in the same pane and process; any other change is read as typed, and the fence holds it: at once
    // when the agent is in another conversation, whose screen that reading never is (#5757).
    const engineProcess = (pid: number): ProcessIdentity => ({ pid, executable: 'claude', startMarker: `start ${pid}` })
    const starting = { agentId: 'a9', sessionId: '', boundAt: null, engine: 'claude', active: true, launch: { state: 'ready' },
      registeredAt: 1, tmuxPane: '%9', primaryRuntimeKey: 'tmux:%9', runtimes: [], transcriptPath: null, processIdentity: null } as unknown as RegisteredSession
    const bound = { ...starting, launch: undefined, sessionId: 's9', boundAt: 2, transcriptPath: '/t/s9.jsonl', processIdentity: engineProcess(7) } as RegisteredSession
    const known = { ...starting, processIdentity: engineProcess(7) } as RegisteredSession
    const resumed = { ...bound, launch: { state: 'ready' }, resumeOnly: true } as RegisteredSession
    // A restart started an engine in the pane and has not seen it yet (#6417): the row names no process, in the same conversation.
    const awaiting = { ...resumed, processIdentity: null, awaitsEngine: '4242:1766000000' } as RegisteredSession
    const { awaitsEngine: _waits, ...unawaited } = awaiting
    const ticking = (second: string) => ({ ...bound, processIdentity: { ...engineProcess(7), startMarker: `Tue Dec 29 04:58${second} 2026`, startTicks: 1 } }) as RegisteredSession
    const cases: Array<[string, RegisteredSession, RegisteredSession | undefined, string | null]> = [
      ['a restarted engine seen since', awaiting, { ...resumed, processIdentity: engineProcess(8) }, null],
      ['a restarted engine not seen yet', awaiting, { ...awaiting }, null],
      ['a restored agent\'s engine seen since', { ...resumed, launch: { state: 'starting' }, processIdentity: null } as RegisteredSession, { ...resumed, processIdentity: engineProcess(8) }, null],
      ['a restarted engine in another conversation', awaiting, { ...resumed, sessionId: 's10' }, 'screen_unreadable'],
      ['a restarted engine whose conversation was bound again', awaiting, { ...resumed, boundAt: 3 }, 'screen_unreadable'],
      ['a restarted engine in another pane', awaiting, { ...resumed, tmuxPane: '%10' }, 'screen_unreadable'],
      // `ps` gives one process another second as the clock moves; its ticks never change (lib/terminalTypes.ts).
      ['the same process, its start told a second later', ticking(':58'), ticking(':59'), null],
      ['another process on its number', ticking(':58'), { ...ticking(':58'), processIdentity: { ...ticking(':58').processIdentity!, startTicks: 2 } }, 'screen_unreadable'],
      ['an engine nobody awaited', unawaited as RegisteredSession, resumed, 'screen_unreadable'],
      ['its first bind', starting, bound, null],
      ['its first bind, the process it knew', known, bound, null],
      ['nothing changed', bound, bound, null],
      ['another process', known, { ...bound, processIdentity: engineProcess(8) }, 'screen_unreadable'],
      ['another pane', starting, { ...bound, tmuxPane: '%10' }, 'screen_unreadable'],
      ['another route', starting, { ...bound, primaryRuntimeKey: 'tmux:%10' }, 'screen_unreadable'],
      ['another registration', starting, { ...bound, registeredAt: 3 }, 'screen_unreadable'],
      ['another engine', starting, { ...bound, engine: 'codex' }, 'screen_unreadable'],
      ['another agent', starting, { ...bound, agentId: 'a10' }, 'screen_unreadable'],
      ['the agent gone', starting, undefined, 'screen_unreadable'],
      ['a rotation', bound, { ...bound, sessionId: 's10', boundAt: 3 }, 'screen_unreadable'],
      ['a resumed conversation rebound', resumed, { ...resumed, sessionId: 's10', boundAt: 3 }, 'screen_unreadable'],
    ]
    for (const [name, typed, after, answer] of cases) {
      let current: RegisteredSession | undefined = typed
      const answers: Array<string | null> = []
      let looks = 0
      const screens = createScreens({ handles: () => false, transport: { read: vi.fn() }, resolve: () => current,
        inline: (engine, capture) => readerEngine(engine) && capture !== null ? screenFor(engine).inspect(capture) : undefined })
      const write = messageWriter({ submission: inlineSubmission, readScreen: screens.read,
        resolve: () => current,
        terminal: {
          validateTerminal: vi.fn(async () => true),
          captureTerminal: vi.fn(async () => { looks++; return READY_PANE }),
          submitTerminalAction: vi.fn(async (_id: string, _text: string, options?: { beforeEnter?: () => Promise<string | null> }) => {
            current = after
            looks = 0
            answers.push(await options!.beforeEnter!())
            return ok
          }),
        } as unknown as InputDeps['terminal'],
      })
      vi.useFakeTimers()
      try {
        const written = write('a9', 'sent while it was starting')
        await vi.advanceTimersByTimeAsync(5_000)
        await written
      } finally { vi.useRealTimers() }
      expect(answers, name).toEqual([answer])
      expect(looks, name).toBe(after?.agentId !== typed.agentId || after.sessionId === typed.sessionId && answer ? 12 : 1)
    }
  })

  it('writes a team turn only into a ready pane whose delivery still holds control', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    expect(await wired.injectTeam!('nobody', 'hi', 'd1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_unavailable' })
    run.setPane(null)
    expect(await wired.injectTeam!('a1', 'hi', 'd1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_unavailable' })
    run.setPane(READY_PANE)
    vi.mocked(run.deps.deliveries.canWrite).mockReturnValueOnce(false)
    expect(await wired.injectTeam!('a1', 'hi', 'd1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_control' })
    expect(await wired.injectTeam!('a1', 'hi', 'd1')).toBe(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 hi'])
  })

  // Its key goes in while the write still reads the pane: typed behind that look, the message could be cleared from the box
  // unread, its Enter going into an empty one (#6050).
  it('types nothing behind a Stop that came since it was asked for: as it waits for the pane, checks the engine, reads the screen or is pasted', async () => {
    const run = deps(), left = new LeftInBox({ ...run.deps, mark: () => {} })
    let stopAt = ''
    const step = (name: string): void => { if (stopAt === name) { stopAt = ''; left.stop('a1') } }
    const { validateTerminal, captureTerminal } = run.deps.terminal
    run.deps.terminal.validateTerminal = async (session) => { step('checked'); return validateTerminal(session) }
    run.deps.terminal.captureTerminal = async (id) => { step('read'); return captureTerminal(id) }
    run.deps.terminal.submitTerminalAction = async (id, text, options) => {
      step('pasted')
      if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
      run.calls.push(`submit ${id} ${text}`)
      return ok
    }
    const wired = sessionInputDeps(run.deps, () => ({ legacyWrite: async (_id, write) => { step('waited'); return write() } }), left)
    const writes: Array<[string, (text: string) => Promise<boolean | TerminalActionResult>]> = [
      ['a teammate\'s', (text) => wired.injectTeam!('a1', text, 'd1')], ['the app\'s', (text) => wired.inject('a1', text)], ['a delivery', (text) => wired.inject('a1', text, 'delivery')]]
    for (const [whose, write] of writes) for (const at of ['waited', 'checked', 'read', 'pasted']) {
      run.calls.length = 0
      stopAt = at
      expect(await write(at), `${whose} ${at}`).toEqual(terminalActionNotStarted(STOPPED_FIRST))
      expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
      // Asked for again after that Stop, it is typed.
      expect(await write(at), `${whose} ${at}`).toBe(ok)
    }
    // Another agent's Stop is not its own.
    left.stop('cx')
    expect(await wired.injectTeam!('a1', 'hi', 'd1')).toBe(ok)
  })

  // Refused as a draft before its write, a teammate's message never came to the look that sends those words first (#6050).
  it('lets a team turn come to its write past a teammate\'s words a Stop put back in the box, or what may be left from before a restart, and past nothing else there', async () => {
    const run = deps(), left = new LeftInBox({ ...run.deps, mark: () => {} }), a1 = agents.get('a1')!
    const wired = sessionInputDeps(run.deps, () => lock([]), left)
    const box = (text: string) => ['────────────', `❯ ${text}`, '────────────', '  ? for shortcuts', ''].join('\n')
    run.setPane(box('review 3f2a9c1'))
    // Nothing went in since the start: its write looks, and refuses another's words.
    expect(await wired.beforeTeamWrite!(a1, 'team:1')).toBeNull()
    expect(await wired.injectTeam!('a1', 'another message', 'team:1')).toMatchObject({ dispatch: 'not_started', reason: 'team_waiting_draft' })
    left.touch('a1')
    expect(await wired.beforeTeamWrite!(a1, 'team:1')).toBe('team_waiting_draft')
    left.typed(a1, 'review 3f2a9c1', { stopped: true })
    expect(await wired.beforeTeamWrite!(a1, 'team:1')).toBe('team_waiting_draft')
    wired.left!.back(a1, ['review 3f2a9c1'])
    expect(await wired.beforeTeamWrite!(a1, 'team:1')).toBeNull()
    run.setPane(null)
    expect(await wired.beforeTeamWrite!(a1, 'team:1')).toBe('team_waiting_unavailable')
  })

  // #4836: `harness send` to a Claude Code at work was refused here as `team_waiting_idle`, and waited for its next
  // tool call or the turn's end. Claude Code and Codex take typing while a turn runs, as a person's.
  it('writes a team turn into a working Claude Code or Codex with an empty composer at once', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    run.setPane(['✻ Pondering… (12s · esc to interrupt)', '', '────────────', '❯ ', '────────────',
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n'))
    expect(await wired.beforeTeamWrite!(agents.get('a1')!, 'team:service:messages:d1')).toBeNull()
    expect(await wired.injectTeam!('a1', 'from a teammate', 'team:service:messages:d1')).toBe(ok)
    run.setPane('◦ Working (5s • esc to interrupt)\n\n\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\n\n  100% context left')
    expect(await wired.injectTeam!('cx', 'from a teammate', 'team:service:messages:d2')).toBe(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from a teammate', 'submit cx from a teammate'])
  })

  // #5661, a real run: Claude Code 2.1.354 waits for its limit's reset itself under an empty prompt. A message typed there
  // would end that wait and run on the limited account: a team turn, a delivery and the Device's all wait, the team turn
  // by the limit's own hold. The person's own from an app goes, as their Enter there would (#6217).
  it('holds a team turn, a delivery and the Device\'s at Claude Code\'s own wait for a limit\'s reset', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    run.setPane(readFileSync(new URL('../engines/claude/__fixtures__/limit-wait-2.1.354-80x24.txt', import.meta.url), 'utf8'))
    expect(await wired.beforeTeamWrite!(agents.get('a1')!, 'team:service:messages:d1')).toBe('team_waiting_limit')
    expect(await wired.injectTeam!('a1', 'from a teammate', 'team:service:messages:d1'))
      .toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_limit' })
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    expect(await wired.inject('a1', 'from the orchestrator', 'delivery')).toEqual(draftHold)
    expect(await device.inject('a1', 'from the lamp', () => {})).toEqual(draftHold)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
    expect(await wired.inject('a1', 'from the app', 'person')).toBe(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from the app'])
  })

  // #4843: after #4836 a delivery (the orchestrator's, a reply's, an agent browser's notice) to a working Claude Code or
  // Codex was typed into the composer as it stood, a person's draft included, and the two were sent together.
  it('types a delivery only into an empty box, read in the pane\'s lock, and a person\'s message as before', async () => {
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    const claudeAtWork = (draft: string) => ['✻ Pondering… (12s · esc to interrupt)', '', '────────────', `❯ ${draft}`, '────────────',
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n')
    const codexAtWork = (draft: string) => `◦ Working (5s • esc to interrupt)\n\n\u001b[1m›\u001b[0m ${draft}\n\n  100% context left`
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    run.setPane(claudeAtWork('half a thought'))
    expect(await wired.inject('a1', 'from the orchestrator', 'delivery')).toEqual(draftHold)
    run.setPane(codexAtWork('half a thought'))
    expect(await wired.inject('cx', 'from the orchestrator', 'delivery')).toEqual(draftHold)
    // A pane not read may hold one.
    expect(await sessionInputDeps(deps({ readScreen: async () => null }).deps, () => lock([])).inject('a1', 'hi', 'delivery')).toEqual(draftHold)
    run.setPane(null)
    expect(await wired.inject('cc', 'hi', 'delivery')).toEqual(draftHold)
    expect(run.calls).toEqual(['lock a1', 'lock cx', 'lock cc'])
    // An OpenClaw that cannot send says so first, as for any message.
    run.setPane(readFileSync(new URL('../engines/openclaw/__fixtures__/screen-history-failed.txt', import.meta.url), 'utf8'))
    expect(await wired.inject('oc', 'hi', 'delivery')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'openclaw_not_ready' })
    run.setPane(claudeAtWork(''))
    expect(await wired.inject('a1', 'from the orchestrator', 'delivery')).toBe(ok)
    run.setPane(claudeAtWork('my own words'))
    expect(await wired.inject('a1', 'from the app')).toEqual({ ...ok, over: claudeAtWork('my own words') })
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from the orchestrator', 'submit a1 from the app'])
  })

  // A draft its prompt row does not show: one whose first row is empty, and a long one Claude Code caps under `↑ N more`
  // or lets outgrow the pane, its `❯` row gone. Each read as an empty box, and a delivery was typed into it.
  it('holds a delivery over a draft its prompt row does not show, the Device\'s too', async () => {
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    const rule = '─'.repeat(40)
    const claude = (...box: string[]) => ['✻ Pondering… (12s · esc to interrupt)', '', ...box, rule,
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n')
    const drafts: Array<[string, string]> = [
      ['a1', claude(rule, '❯ ', '  my second line')],
      ['a1', claude(`─── ↑ 12 more ${'─'.repeat(20)}`, '  line 13 of my draft', '  line 14')],
      // Taller than the pane: the draft's rows fill it down to the box's bottom rule.
      ['a1', ['  line 40 of my draft', '  line 41', rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n')],
      ['cx', '◦ Working (5s • esc to interrupt)\n\n\u001b[1m›\u001b[0m \n  my second line\n\n  100% context left'],
    ]
    const run = deps()
    const session = sessionInputDeps(run.deps, () => lock(run.calls))
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    for (const [id, pane] of drafts) {
      run.setPane(pane)
      expect(await session.inject(id, 'from the orchestrator', 'delivery')).toEqual(draftHold)
      expect(await device.inject(id, 'from the lamp', () => {})).toEqual(draftHold)
    }
    // A dialog's rows read as text in the box: it says so itself, never a draft.
    run.setPane(CLAUDE_PERMISSION)
    expect(await session.inject('a1', 'from the orchestrator', 'delivery')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'permission_open' })
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
  })

  // A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872); 8 rows
  // cuts every dialog these captures hold (Desktop's floor is 12). Cut so, a dialog holds a person's message, a delivery,
  // the Device's, a team turn and a command as at its full height, where none of them is typed. Captures from
  // lib/__fixtures__.
  it('holds every route\'s message from a dialog in a pane 8 rows tall as at its full height', async () => {
    const run = deps()
    const session = sessionInputDeps(run.deps, () => lock(run.calls))
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    const outcome = (result: boolean | TerminalActionResult) => typeof result === 'boolean' ? (result ? 'typed' : 'refused')
      : result.state === 'succeeded' ? 'typed' : result.reason
    const routes = async (id: string, pane: string) => {
      run.setPane(pane)
      return [outcome(await session.inject(id, 'from the app')), outcome(await session.inject(id, 'from the orchestrator', 'delivery')),
        outcome(await device.inject(id, 'from the lamp', () => {})), outcome(await session.injectTeam!(id, 'from a teammate', 'd1')),
        // A command is held by text in the box before a dialog: at full height the person's last message, echoed `❯` over
        // the dialog, reads as such text. Held either way.
        outcome(await session.injectCommand!(id, '/session')) === 'typed' ? 'typed' : 'held']
    }
    const full: Record<string, string[]> = {}
    const short: Record<string, string[]> = {}
    for (const [id, name] of [['a1', 'permission-claude.txt'], ['a1', 'permission-claude-plan.txt'], ['cx', 'permission-codex.txt'],
      ['a1', 'question-single.txt'], ['a1', 'question-multi.txt'], ['a1', 'question-tabs.txt'], ['cx', 'question-codex.txt']]) {
      full[name] = await routes(id, fixture(name))
      short[name] = await routes(id, shortPane(fixture(name)))
    }
    expect(Object.values(full).flat()).not.toContain('typed')
    expect(short).toEqual(full)
  })

  // The daemon stops while it waits for the pane or its screen: asked last, right before the paste (#6058).
  it('types no command of the engine\'s own once it no longer may', async () => {
    const run = deps(), session = sessionInputDeps(run.deps, () => lock(run.calls))
    let may = true
    const read = run.deps.readScreen
    run.deps.readScreen = async (...asked) => { may = false; return read(...asked) }
    const late = sessionInputDeps(run.deps, () => lock(run.calls))
    expect(await late.injectCommand!('a1', '/session', () => may)).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
    may = true
    expect(await session.injectCommand!('a1', '/session', () => true)).toMatchObject({ state: 'succeeded' })
  })

  // It waits for the pane once its screen was read, seconds for one another write holds.
  it('types no command of the engine\'s own once it no longer may, asked again as the paste begins', async () => {
    let may = true
    const run = deps(), submit = vi.fn(async (_id: string, _line: string, options?: SubmitOptions) => { may = false; return options!.allowed!() ? ok : terminalActionNotStarted('revoked') })
    run.deps.terminal.submitTerminalAction = submit
    const session = sessionInputDeps(run.deps, () => lock(run.calls))
    expect(await session.injectCommand!('a1', '/session', () => may)).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    expect(submit).toHaveBeenCalledOnce()
  })

  // The same through real captures of Claude Code 2.1.327, 2.1.337 and 2.1.339, each at the height it was taken: a dialog
  // whose question line is cut, and the shortest pane that shows it (engines/claude/__fixtures__/README.md). Each holds
  // every route for the question, a command too: the fullscreen dialog draws over the person's echoed `❯` line, so no
  // text in a box holds it first, as at full height in lib/__fixtures__/question-single.txt.
  it('holds every route\'s message from a real Claude Code dialog, cut or whole, for the question', async () => {
    const run = deps()
    const session = sessionInputDeps(run.deps, () => lock(run.calls))
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    const outcome = (result: boolean | TerminalActionResult) => typeof result === 'boolean' ? (result ? 'typed' : 'refused')
      : result.state === 'succeeded' ? 'typed' : result.reason
    const routes = async (pane: string) => {
      run.setPane(pane)
      return [outcome(await session.inject('a1', 'from the app')), outcome(await session.inject('a1', 'from the orchestrator', 'delivery')),
        outcome(await device.inject('a1', 'from the lamp', () => {})), outcome(await session.injectTeam!('a1', 'from a teammate', 'd1')),
        outcome(await session.injectCommand!('a1', '/session'))]
    }
    const held = ['question_open', 'question_open', 'question_open', 'team_waiting_user', 'question_open']
    const folder = new URL('../engines/claude/__fixtures__/', import.meta.url)
    const names = readdirSync(folder).filter((name) => name.startsWith('question-'))
    expect(names.length).toBeGreaterThan(30)
    const read: Record<string, string[]> = {}
    for (const name of names) read[name] = await routes(readFileSync(new URL(name, folder), 'utf8'))
    expect(read).toEqual(Object.fromEntries(names.map((name) => [name, held])))
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
  })

  // Claude Code caps a long draft's box to the rows it has (#4815): in a pane 8 rows tall, the capped top rule, the
  // draft's last rows, the bottom rule and the footer (engines/claude/__fixtures__/capped-draft-2.1.339-100x27.txt). No
  // prompt row is found there (`team_waiting_idle`), which holds no person's message (#6217): it goes as before.
  it('types a person\'s message after a long draft in a pane 8 rows tall, and holds a delivery and a team turn', async () => {
    const lines = readFileSync(new URL('../engines/claude/__fixtures__/capped-draft-2.1.339-100x27.txt', import.meta.url), 'utf8').split('\n')
    const top = lines.findIndex((line) => line.includes('↑ 12 more'))
    const pane = [lines[top], ...lines.slice(20, 27)].join('\n')
    expect(pane.split('\n')).toHaveLength(8)
    const run = deps()
    run.setPane(pane)
    const session = sessionInputDeps(run.deps, () => lock(run.calls))
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    expect(await session.inject('a1', 'from the orchestrator', 'delivery')).toEqual(draftHold)
    expect(await device.inject('a1', 'from the lamp', () => {})).toEqual(draftHold)
    expect(await session.injectTeam!('a1', 'from a teammate', 'd1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_idle' })
    expect(await session.inject('a1', 'from the app', 'person')).toBe(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from the app'])
  })

  // A box it can't read holds no person's message (#6217): it may hold nothing. A delivery waits there, as before.
  it('a person\'s message from an app: held by a draft read in the box, not by a box it can\'t read', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    run.setPane(readFileSync(new URL('../engines/claude/__fixtures__/multiline-draft-dialog-words-2.1.339-100x30.txt', import.meta.url), 'utf8'))
    expect(await wired.inject('a1', 'from the app', 'person')).toEqual(draftHold)
    // The agent's first task, typed into the box as it stands.
    expect(await wired.inject('a1', 'the first task')).toMatchObject({ state: 'succeeded' })
    const unread = deps({ readScreen: async () => null })
    const blind = sessionInputDeps(unread.deps, () => lock(unread.calls))
    expect(await blind.inject('a1', 'from the app', 'person')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'screen_unreadable' })
    expect(await blind.inject('a1', 'from the orchestrator', 'delivery')).toEqual(draftHold)
  })

  // An IDE connected draws what is open there first in Claude Code's box, over two rows of a narrow pane (#6246): taken for a
  // draft, it held every message for as long as the file was open. Words beside it are one, on whichever row.
  it('a message from an app and a delivery go into a box with only an IDE\'s label, and wait for words beside it', async () => {
    const lines: string[] = []
    for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation((...line) => { lines.push(line.join(' ')) })
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const draftHold = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
    const drawn = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/ide-${name}.txt`, import.meta.url), 'utf8')
    for (const size of ['80x24', '40x24', '28x24']) {
      run.calls.length = 0
      run.setPane(drawn(`long-box-empty-2.1.358-${size}`))
      expect(await wired.inject('a1', 'from the app', 'person')).toMatchObject({ state: 'succeeded' })
      expect(await wired.inject('a1', 'from the orchestrator', 'delivery')).toMatchObject({ state: 'succeeded' })
      expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from the app', 'submit a1 from the orchestrator'])
      run.setPane(drawn(`long-words-2.1.358-${size}`))
      expect(await wired.inject('a1', 'from the app', 'person')).toEqual(draftHold)
    }
    run.setPane(drawn('word-below-2.1.358-28x24'))
    expect(await wired.inject('a1', 'from the app', 'person')).toEqual(draftHold)
    expect(lines.join('\n')).not.toMatch(/⧉|made-up|notes/)
  })

  // The app's own words that may stand in the box are read against it in the lock: a read that fails knows nothing, and the
  // message waits for the box as for any draft (#6217).
  it('a person\'s message from an app, the box unread against the app\'s own words: it waits', async () => {
    const run = deps({ submission: { ...inlineSubmission, read: async () => { throw new Error('gone') } } })
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    run.setPane(readFileSync(new URL('../engines/claude/__fixtures__/multiline-draft-dialog-words-2.1.339-100x30.txt', import.meta.url), 'utf8'))
    const box = { verdict: (reads: (words: string) => Promise<boolean>) => reads('what the Stop put back'), emptied: () => {} }
    expect(await wired.inject('a1', 'from the app', 'person', undefined, box)).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' })
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([])
  })

  // #6217, the second design: whose marked puts are in the box is read in the lock. A box read empty starts the record again;
  // over a draft, its verdict lets the message in with the app's own puts.
  it('a person\'s message from an app that marks its puts: a box read empty starts the record again, a draft is weighed by it', async () => {
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const asked: string[] = []
    const box = (goes: boolean) => ({ verdict: async () => { asked.push('verdict'); return goes }, emptied: () => { asked.push('emptied') } })
    run.setPane(READY_PANE)
    expect(await wired.inject('a1', 'into the empty box', 'person', undefined, box(false))).toMatchObject({ state: 'succeeded' })
    expect(asked).toEqual(['emptied'])
    run.setPane(readFileSync(new URL('../engines/claude/__fixtures__/multiline-draft-dialog-words-2.1.339-100x30.txt', import.meta.url), 'utf8'))
    expect(await wired.inject('a1', 'with its own puts', 'person', undefined, box(true))).toMatchObject({ state: 'succeeded' })
    expect(await wired.inject('a1', 'over a draft', 'person', undefined, box(false))).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' })
    expect(asked).toEqual(['emptied', 'verdict', 'verdict'])
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 into the empty box', 'submit a1 with its own puts'])
  })

  // Only a prompt row read empty says the box is empty: a pane whose prompt row wasn't found, and Claude Code's wait for its
  // limit's reset, let the message go as before, and tell the record nothing (#6217).
  it('a box not read (no prompt row) leaves the record unknown', async () => {
    const lines = readFileSync(new URL('../engines/claude/__fixtures__/capped-draft-2.1.339-100x27.txt', import.meta.url), 'utf8').split('\n')
    const top = lines.findIndex((line) => line.includes('↑ 12 more'))
    const panes = [[lines[top], ...lines.slice(20, 27)].join('\n'),
      readFileSync(new URL('../engines/claude/__fixtures__/limit-wait-2.1.354-80x24.txt', import.meta.url), 'utf8')]
    const run = deps()
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    const asked: string[] = []
    const box = { verdict: async () => { asked.push('verdict'); return false }, emptied: () => { asked.push('emptied') } }
    for (const pane of panes) {
      run.setPane(pane)
      expect(await wired.inject('a1', 'from the app', 'person', undefined, box)).toBe(ok)
    }
    expect(asked).toEqual([])
  })

  // Claude Code says `Starting MCP servers` under its empty box as it starts, which is no draft: a message is typed then
  // (messageHold.ts). Read as one, a delivery to an agent just launched waited for it, and was given up as `draft_open`.
  it('types a delivery into an empty box while Claude Code starts its MCP servers, the Device\'s too', async () => {
    const rule = '─'.repeat(40)
    const run = deps()
    run.setPane(['', rule, '❯ ', rule, '  ? for shortcuts', '  Starting MCP servers (1/3)…', ''].join('\n'))
    expect(await sessionInputDeps(run.deps, () => lock(run.calls)).inject('a1', 'from the orchestrator', 'delivery')).toBe(ok)
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: () => null, submit: () => {}, cancelDelivery: () => false }))
    expect(await device.inject('a1', 'from the lamp', () => {})).toBe(ok)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from the orchestrator', 'submit a1 from the lamp'])
  })

  it('holds an orchestrator\'s delivery over a draft until the box is empty, then types it at once', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = deps()
      const { input, submitAgent } = createInput(run.deps)
      const typed = () => run.calls.filter((call) => call.startsWith('submit') || call.startsWith('key'))
      run.setPane('✻ Pondering… (12s · esc to interrupt)\n\n────────────\n❯ half a thought\n────────────\n  ? for shortcuts')
      input.setTurnOpen('a1', true)
      submitAgent('a1', 'from the orchestrator', 'orchestrator-1')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(typed()).toEqual([])
      expect(run.deps.deliveries.settled).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'rejected' }))
      run.setPane('✻ Pondering… (18s · esc to interrupt)\n\n────────────\n❯ \n────────────\n  ? for shortcuts')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed()).toEqual(['submit a1 from the orchestrator'])
      input.forget('a1')
    } finally { vi.useRealTimers() }
  })

  it('holds team and device writes when an otherwise readable screen has no worker evidence', async () => {
    const run = deps({ readScreen: async () => null })
    const wired = sessionInputDeps(run.deps, () => lock(run.calls))
    expect(await wired.beforeTeamWrite!(agents.get('a1')!)).toBe('team_waiting_unavailable')
    expect(await wired.inject('a1', 'hello')).toMatchObject({ dispatch: 'not_started', reason: 'screen_unreadable' })
    expect(await wired.injectTeam!('a1', 'hello', 'delivery')).toMatchObject({ dispatch: 'not_started', reason: 'team_waiting_unavailable' })
    const device = deviceInputDeps(run.deps, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    expect(await device.isAwaitingUser!(agents.get('a1')!)).toBe(true)
    expect(run.deps.terminal.submitTerminalAction).not.toHaveBeenCalled()
    expect(run.deps.terminal.keyTerminalAction).not.toHaveBeenCalled()
  })

  // A message that could not be delivered is the message's failure, not the turn's: the app that sent it is told, and
  // the devices are not, as they would draw a turn that runs on, or ended well, as failed (#5493).
  it('reports an undelivered message to the app that sent it, and no turn error to the devices', () => {
    const { deps: given } = deps()
    const unconfirmed = 'The message delivery could not be confirmed. Check the agent before trying again.'
    sessionInputDeps(given, () => lock([])).onError('s1', unconfirmed)
    expect(given.clients.send).toHaveBeenCalledWith({ type: 'error', agentId: 'a1', dbSessionId: 's1', payload: { message: unconfirmed } })
    expect(given.clients.sendCommander).not.toHaveBeenCalled()
  })

  it('opens a Command Code turn on our own paste, in its worker, and nobody else\'s', async () => {
    const { deps: given, normalizer } = deps()
    const wired = sessionInputDeps(given, () => lock([]))
    for (const id of ['a1', 'nobody', 'cc-new', 'cc-none']) wired.onSubmitted!(id, 'hi')
    await Promise.resolve(); await Promise.resolve()
    expect(given.emit).not.toHaveBeenCalled()
    wired.onSubmitted!('cc', 'hi')
    await vi.waitFor(() => expect(given.emit).toHaveBeenCalledWith('cc-s', [{ type: 'turn_started', text: 'hi' }]))
    expect(normalizer.openTurn).toHaveBeenCalledWith('cc-s', 'hi')
  })

  // Found end to end (e2e/openclawShow.e2e.ts row 13): OpenClaw draws a message's run at once (`sending`), and writes its
  // first row only when its Gateway does, 15-45 s on a slow one: `show` read the run off the pane while `ps` said idle
  // until the binding pass had read the run's timer change.
  it('says an OpenClaw works from our own paste of a message, and nobody else', () => {
    const sending = vi.fn()
    const wired = sessionInputDeps(deps({ sending }).deps, () => lock([]))
    for (const id of ['a1', 'nobody', 'cc']) wired.onSubmitted!(id, 'hi')
    expect(sending).not.toHaveBeenCalled()
    wired.onSubmitted!('oc', 'hi')
    expect(sending.mock.calls).toEqual([['agent:main:oc']])
  })
})

describe('the device input\'s dependencies', () => {
  it('reaches the terminal directly, its messages through the one writer', async () => {
    const { deps: given } = deps()
    const wired = deviceInputDeps(given, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    expect(wired.getSession('a1')?.sessionId).toBe('s1')
    expect(wired.validateRuntime).toBe(given.terminal.validateTerminal)
    expect(wired.sendKey).toBe(given.terminal.keyTerminalAction)
    expect(wired.capture).toBe(given.terminal.captureTerminal)
    // Its writes are read first, as every message's is.
    expect(await wired.inject('a1', 'hello', () => {})).toBe(ok)
    expect(given.terminal.captureTerminal).toHaveBeenCalledWith('a1')
  })

  it('waits for the person when the pane cannot be read or asks a question', async () => {
    const run = deps()
    const wired = deviceInputDeps(run.deps, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    run.setPane(null)
    expect(await wired.isAwaitingUser!(agents.get('a1')!)).toBe(true)
    // What it cannot read it does not say asks.
    expect(await wired.asking!(agents.get('a1')!)).toBe(false)
    run.setPane(READY_PANE)
    expect(await wired.isAwaitingUser!(agents.get('a1')!)).toBe(false)
  })

  it('waits for the person while anything a message is not typed into is open', async () => {
    const run = deps()
    const wired = deviceInputDeps(run.deps, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    run.setPane(CLAUDE_PERMISSION)
    expect(await wired.isAwaitingUser!(agents.get('a1')!)).toBe(true)
    run.setPane(CLAUDE_REWIND_LIST)
    expect(await wired.isAwaitingUser!(agents.get('a1')!)).toBe(true)
    run.setPane(CODEX_BROWSING_SCROLLBACK)
    expect(await wired.isAwaitingUser!(agents.get('cx')!)).toBe(true)
  })

  it('hands queued input to the controller, the control for a message of a Device included', () => {
    const { deps: given } = deps()
    const controller = { acquireControl: vi.fn(() => null), submit: vi.fn(), cancelDelivery: vi.fn(() => true) }
    const wired = deviceInputDeps(given, () => controller)
    wired.acquireControl('a1')
    wired.legacySubmit('a1', 'hi', 'd1')
    expect(wired.legacyCancel('d1')).toBe(true)
    expect(controller.acquireControl).toHaveBeenCalledWith('a1', { duringTurn: true })
    expect(controller.submit).toHaveBeenCalledWith('a1', 'hi', 'd1')
    expect(controller.cancelDelivery).toHaveBeenCalledWith('d1')
  })

  it('tells the device service what happened, when there is one', () => {
    const run = deps()
    const wired = deviceInputDeps(run.deps, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    const status = { agentId: 'a1' } as unknown as Parameters<NonNullable<typeof wired.onInputStatus>>[0]
    wired.onDelivery(delivery('d1'))
    wired.onDispatch!('a1', 'd1', 'hi')
    wired.onDispatch!('nobody', 'd2', 'hi')
    wired.onInputStatus(status)
    wired.onForget!('a1')
    expect(run.device.delivery).toHaveBeenCalledTimes(1)
    expect(run.device.inputDispatched.mock.calls).toEqual([['a1', 'd1', 'hi', 's1'], ['nobody', 'd2', 'hi', undefined]])
    expect(run.device.inputStatus).toHaveBeenCalledWith(status)
    expect(run.device.agentGone).toHaveBeenCalledWith('a1')
    const none = deviceInputDeps(deps({ device: () => undefined }).deps, () => ({ acquireControl: vi.fn(), submit: vi.fn(), cancelDelivery: vi.fn() }))
    expect(() => {
      none.onDelivery(delivery('d3'))
      none.onDispatch!('a1', 'd3', 'hi')
      none.onInputStatus(status)
      none.onForget!('a1')
    }).not.toThrow()
  })
})

// #4843: the lamp's message to a working Claude Code or Codex went its own way (`AutonomousDeviceInput`), with no look for a
// draft, and was typed into the person's half-written prompt and sent with it.
describe('the lamp\'s message to a working agent', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
  const claudeAtWork = (draft: string) => ['✻ Pondering… (12s · esc to interrupt)', '', '────────────', `❯ ${draft}`, '────────────',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n')

  function lamp(pane: string) {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = deps()
    run.setPane(pane)
    const { deviceInput } = createInput(run.deps)
    deviceInput.onTurnStarted('a1', 'existing task')
    const typed = () => run.calls.filter((call) => call.startsWith('submit') || call.startsWith('key'))
    const rejected = (deliveryId: string) => run.device.delivery.mock.calls.some(([event]) => event.deliveryId === deliveryId && event.state === 'rejected')
    return { run, deviceInput, typed, rejected }
  }

  it('waits for a person\'s draft to leave the box, pasting nothing, then pastes it at the next look', async () => {
    const { run, deviceInput, typed, rejected } = lamp(claudeAtWork('half a thought'))
    deviceInput.submit('a1', 'from the lamp', 'lamp-1')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(typed()).toEqual([])
    expect(rejected('lamp-1')).toBe(false)
    expect(run.device.inputStatus).toHaveBeenCalledWith({ sessionId: 'a1', deliveryId: 'lamp-1', mode: 'daemon_queue', phase: 'waiting_for_user' })
    run.setPane(claudeAtWork(''))
    await vi.advanceTimersByTimeAsync(1_500)
    expect(typed()).toEqual(['submit a1 from the lamp'])
    deviceInput.forget('a1')
  })

  it('gives the message up as draft_open when the draft stays three minutes, typing nothing', async () => {
    const { run, deviceInput, typed } = lamp(claudeAtWork('half a thought'))
    deviceInput.submit('a1', 'from the lamp', 'lamp-1')
    await vi.advanceTimersByTimeAsync(182_000)
    expect(run.device.delivery).toHaveBeenCalledWith({ sessionId: 'a1', deliveryId: 'lamp-1', state: 'rejected', reason: 'draft_open' })
    expect(typed()).toEqual([])
    deviceInput.forget('a1')
  })

  it('pastes into an empty box and presses Enter again while its own text stays there', async () => {
    const { run, deviceInput, typed } = lamp(claudeAtWork(''))
    vi.mocked(run.deps.terminal.submitTerminalAction).mockImplementation(async (id: string, text: string) => {
      run.calls.push(`submit ${id} ${text}`)
      run.setPane(claudeAtWork(text))
      return ok
    })
    deviceInput.submit('a1', 'from the lamp', 'lamp-1')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(typed()).toEqual(['submit a1 from the lamp', 'key a1 Enter'])
    deviceInput.forget('a1')
  })

  it('still waits, unrejected, while a dialog is open', async () => {
    const { run, deviceInput, typed, rejected } = lamp(CLAUDE_PERMISSION)
    deviceInput.submit('a1', 'from the lamp', 'lamp-1')
    await vi.advanceTimersByTimeAsync(200_000)
    expect(typed()).toEqual([])
    expect(rejected('lamp-1')).toBe(false)
    expect(run.device.inputStatus).toHaveBeenCalledWith({ sessionId: 'a1', deliveryId: 'lamp-1', mode: 'daemon_queue', phase: 'waiting_for_user' })
    deviceInput.forget('a1')
  })
})

describe('createInput', () => {
  afterEach(() => vi.restoreAllMocks())

  it('wires the two controllers to each other: a queued write takes the device lock, a message of a Device takes queue control', async () => {
    const run = deps()
    const inputs = createInput(run.deps)
    const lockWrite = vi.spyOn(inputs.deviceInput, 'legacyWrite')
    const acquire = vi.spyOn(inputs.input, 'acquireControl')
    // What each controller was given (its constructor's dependencies) reaches the other one.
    const given = (controller: object) => (controller as unknown as { deps: Record<string, (...args: unknown[]) => unknown> }).deps
    expect(await given(inputs.input).inject('a1', 'hello')).toBe(ok)
    expect(lockWrite).toHaveBeenCalledWith('a1', expect.any(Function))
    const release = given(inputs.deviceInput).acquireControl('a1') as (() => void) | null
    expect(acquire).toHaveBeenCalledWith('a1', { duringTurn: true })
    expect(release).toBeTypeOf('function')
    release!()
  })

  // Command Code's box is not read, so no Stop is kept for it: only the end of the stop's answers holds its Enter (#6058).
  it('presses no Enter once Harness has answered as it stops, on an engine whose box is not read', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const steps: string[] = []
    const run = deps()
    run.deps.terminal.captureTerminal = async () => '> \n'
    run.deps.readScreen = (async () => ({ busy: false, waiting: false, messageHold: null, teamHold: null, pane: { draft: false, idle: true } })) as unknown as InputDeps['readScreen']
    run.deps.terminal.submitTerminalAction = async (_id: string, text: string, options?: SubmitOptions) => {
      if (!options!.allowed!()) return terminalActionNotStarted('revoked')
      steps.push(`paste ${text}`)
      options!.at!('pasted')
      await new Promise((looked) => setTimeout(looked, 2 * ANSWER_WITHIN_MS))
      const why = await options!.beforeEnter!()
      if (why) return terminalEnterWithheld(why)
      steps.push('Enter')
      return ok
    }
    const inputs = createInput(run.deps), told: unknown[][] = []
    inputs.submitAgent('cc', 'hello', undefined, (...said: unknown[]) => { told.push(said) })
    await vi.advanceTimersByTimeAsync(0)
    const answered = inputs.answerWaiting()
    await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS)
    await answered
    await vi.advanceTimersByTimeAsync(60_000)
    expect(steps).toEqual(['paste hello'])
    expect(told).toEqual([['withheld', messageStillWaitsText('commandcode')]])
  })

  describe('as Harness stops, by the core\'s own control and coordinator', () => {
    const pane: TerminalRuntimeRef = { backend: 'tmux', paneId: '%1' }
    const asked = '00000000-0000-4000-8000-000000000001'
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    /** Claude Code in a pane whose engine is asked for without end once [hangs]. */
    const agent = () => {
      const row = { agentId: 'a1', sessionId: 's1', active: true, engine: 'claude', runtimes: [pane], primaryRuntimeKey: terminalRouteKey(pane) } as RegisteredSession
      const t = { hangs: false, screen: READY_PANE as string | null, held: false, writes: [] as string[] }
      const backend = {
        name: 'tmux', instanceId: 'tmux:default',
        validate: async () => t.hangs ? new Promise(() => {}) : { state: 'alive' },
        capture: async () => t.screen === null ? { state: 'failed', reason: 'timed out' } : { state: 'succeeded', value: t.screen },
        submitText: async (_pane: TerminalRuntimeRef, text: string, options?: SubmitOptions) => {
          t.writes.push(text)
          options?.at?.('pasted')
          return terminalEnterWithheld('screen_unreadable')
        },
        sendKey: async (_pane: TerminalRuntimeRef, key: string) => { t.writes.push(key); return ok },
      } as unknown as TerminalBackend
      const terminals = new TerminalBackendCoordinator([backend], ['tmux']), resolve = (id: string) => id === 'a1' || id === 's1' ? row : undefined
      const run = deps({ resolve, byAgent: resolve, terminal: createTerminalControl({ resolve, terminals }) })
      const inputs = createInput(run.deps)
      return { t, run, terminals, inputs, stop: async () => {
        const answered = inputs.answerWaiting()
        await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS)
        await answered
      }, told: () => vi.mocked(run.deps.clients.send).mock.calls.map(([frame]) => frame).filter(({ type }) => type === 'message_outcome').map(({ payload }) => (payload as { state: string }).state) }
    }

    it.each(['a person', 'a teammate'])('a message of %s, its pane leased and its engine being asked for: typed nowhere, and never in doubt', async (whose) => {
      const { t, run, terminals, inputs, stop, told } = agent(), lease = terminals.acquireLease.bind(terminals)
      vi.spyOn(terminals, 'acquireLease').mockImplementation(async (session) => { const got = await lease(session); t.hangs = true; return got })
      if (whose === 'a person') inputs.messageRequest({ agentId: 'a1', content: 'hello', messageId: asked, engine: 'claude' })
      else inputs.submitAgent('a1', 'hello', 'team:msg:1')
      await vi.advanceTimersByTimeAsync(100)
      expect(t.hangs).toBe(true)
      await stop()
      expect(t.writes).toEqual([])
      expect(told()).toEqual(whose === 'a person' ? ['refused'] : [])
      expect(run.deps.deliveries.settled).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'unknown' }))
    })

    it('one whose Enter was held back, its pane being asked for again to press it: in the prompt, not in doubt', async () => {
      const { t, inputs, stop, told } = agent()
      inputs.messageRequest({ agentId: 'a1', content: 'hello', messageId: asked, engine: 'claude' })
      await vi.advanceTimersByTimeAsync(100)
      expect(t.writes).toEqual(['hello'])
      t.screen = READY_PANE.replace('❯', '❯ hello')
      t.hangs = true
      await vi.advanceTimersByTimeAsync(5_000)
      await stop()
      expect(t.writes).toEqual(['hello'])
      expect(told().at(-1)).toBe('in_prompt')
    })
  })

  it('takes control of a pane only when both the queue and the terminal grant it, and gives both back', () => {
    const run = deps()
    const inputs = createInput(run.deps)
    const released: string[] = []
    const acquire = vi.spyOn(inputs.input, 'acquireControl')
    acquire.mockReturnValueOnce(null)
    expect(inputs.acquireTerminalControl('s1')).toBeNull()
    expect(acquire).toHaveBeenLastCalledWith('a1', undefined)
    acquire.mockReturnValueOnce(() => { released.push('input') })
    vi.mocked(run.deps.terminal.pinTerminalControl).mockReturnValueOnce(null)
    expect(inputs.acquireTerminalControl('a1', { forAnswer: true })).toBeNull()
    expect(released).toEqual(['input'])
    acquire.mockReturnValueOnce(() => { released.push('input') })
    vi.mocked(run.deps.terminal.pinTerminalControl).mockReturnValueOnce(() => { released.push('terminal') })
    const release = inputs.acquireTerminalControl('unknown-agent')!
    expect(acquire).toHaveBeenLastCalledWith('unknown-agent', undefined)
    release()
    expect(released).toEqual(['input', 'terminal', 'input'])
    // A pin that throws keeps nothing: the queue's control is given back, so the next answer gets the pane.
    acquire.mockReturnValueOnce(() => { released.push('input') })
    vi.mocked(run.deps.terminal.pinTerminalControl).mockImplementationOnce(() => { throw new Error('pin failed') })
    expect(() => inputs.acquireTerminalControl('a1', { forAnswer: true })).toThrow('pin failed')
    expect(released).toEqual(['input', 'terminal', 'input', 'input'])
  })

  it('says input is on its way into a pane for a control held on it, a Device\'s write and a client\'s keys, and for no other pane', async () => {
    const inputs = createInput(deps().deps)
    expect(inputs.underWay('a1')).toBe(false)
    const release = inputs.acquireTerminalControl('a1', { forAnswer: true })!
    expect([inputs.underWay('a1'), inputs.underWay('cx')]).toEqual([true, false])
    release()
    expect(inputs.underWay('a1')).toBe(false)
    let pressed!: () => void
    const keys = inputs.deviceInput.exclusiveWrite('a1', Date.now() + 8_000, () => new Promise<void>((resolve) => { pressed = resolve }))
    expect([inputs.underWay('a1'), inputs.underWay('cx')]).toEqual([true, false])
    pressed()
    await keys
    await vi.waitFor(() => expect(inputs.underWay('a1')).toBe(false))
    inputs.deviceInput.submit('a1', 'from the lamp', 'lamp-1')
    expect(inputs.underWay('a1')).toBe(true)
    inputs.deviceInput.forget('a1')
  })

  // Found in review: the row let a taken first task go after the turn's frame was pushed from the row still holding it,
  // and nothing pushed the agent again: it read starting through its whole first turn.
  it('ends a turn that takes a first task with the agent pushed, no longer starting', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const row = { ...agents.get('oc')!, firstTaskTyped: { text: 'Say hello', at: 1 } } as RegisteredSession
    const starting: boolean[] = []
    const taken = vi.fn(async () => {
      await Promise.resolve()
      delete row.firstTaskTyped
      return true
    })
    const run = deps({
      resolve: (id) => id === 'oc' ? row : agents.get(id),
      firstTask: { untype: vi.fn(async () => true), retype: vi.fn(async () => null), taken },
      sync: (id) => { starting.push(agentStarting(row, inputs.input.firstTaskWaiting(id), Date.now())) },
    })
    run.setPane(readFileSync(new URL('../engines/openclaw/__fixtures__/screen-plain.txt', import.meta.url), 'utf8'))
    const inputs = createInput(run.deps)
    inputs.input.expectFirstTask('oc')
    inputs.input.submitFirstTask('oc', 'Say hello')
    await vi.waitFor(() => expect(inputs.input.awaitingConfirmation('oc')).toBe(true))
    inputs.input.onTurnStarted('oc', 'Say hello')
    await vi.waitFor(() => expect(taken).toHaveBeenCalled())
    await vi.waitFor(() => expect(starting.at(-1)).toBe(false))
    inputs.input.forget('oc')
  })

  it('lets an agent\'s typed first task go from its row once a turn takes it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const taken = vi.fn(async () => true)
    const run = deps({ firstTask: { untype: vi.fn(async () => true), retype: vi.fn(async () => null), taken } })
    run.setPane(readFileSync(new URL('../engines/openclaw/__fixtures__/screen-plain.txt', import.meta.url), 'utf8'))
    const { input } = createInput(run.deps)
    input.expectFirstTask('oc')
    input.submitFirstTask('oc', 'Say hello')
    await vi.waitFor(() => expect(input.awaitingConfirmation('oc')).toBe(true))
    input.onTurnStarted('oc', 'Say hello')
    expect(taken.mock.calls).toEqual([['oc']])
    input.forget('oc')
  })

  it('submits a message under the agent\'s id, adapting a slash command its engine lacks', () => {
    const inputs = createInput(deps().deps)
    const submit = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.submitAgent('s1', 'hello', 'd1')
    inputs.submitAgent('cc', '/loop fix it')
    inputs.submitAgent('nobody', 'hi')
    expect(submit.mock.calls).toEqual([
      ['a1', 'hello', 'd1', undefined, undefined],
      ['cc', 'fix it', undefined, undefined, undefined],
      ['nobody', 'hi', undefined, undefined, undefined],
    ])
    expect(log.mock.calls.flat().filter((line) => String(line).includes('slash-command adapted'))).toHaveLength(1)
  })

  it('logs a held delivery once, not once for every retry of the same delivery id', () => {
    const inputs = createInput(deps().deps)
    vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // The backend retries a held delivery every second under the same id.
    inputs.submitAgent('s1', 'hello', 'd1')
    inputs.submitAgent('s1', 'hello', 'd1')
    inputs.submitAgent('s1', 'hello', 'd2')
    // A person's own message has no delivery id and is logged every time, as before.
    inputs.submitAgent('s1', 'typed')

    expect(log.mock.calls.flat().filter((line) => String(line).includes(' recv · '))).toHaveLength(3)
    // The remembered ids are bounded: an id that has scrolled out is logged again rather than kept for the life
    // of the daemon (256 ids, the backend's own retry window).
    const before = log.mock.calls.flat().filter((line) => String(line).includes(' recv · ')).length
    for (let i = 0; i < 256; i++) inputs.submitAgent('s1', 'held', `bulk-${i}`)
    inputs.submitAgent('s1', 'hello', 'd1')
    const after = log.mock.calls.flat().filter((line) => String(line).includes(' recv · ')).length
    expect(after - before).toBe(257)
  })
})

/** An agent whose row says Harness's words may be in its box, as a daemon finds it after a restart (#6058). */
describe('a row marked with words in its box', () => {
  const rule = '─'.repeat(60)
  const box = (text: string) => ['● Done.', '', rule, `❯ ${text}`, rule, '  ? for shortcuts'].join('\n')
  const marked = (over: Partial<InputDeps> = {}) => {
    const processIdentity = { pid: 1, executable: '/fixture/claude', startMarker: 'one' }
    const row = { ...agents.get('a1')!, processIdentity, wordsInBox: { process: processIdentity, at: 1 } } as RegisteredSession
    const run = deps({ resolve: () => row, byAgent: () => row,
      markWordsInBox: vi.fn((_id, mark) => { if (mark) row.wordsInBox = mark; else delete row.wordsInBox }), ...over })
    row.wordsInBox!.at = Date.now() - 60_000
    run.setPane(box('words from before'))
    return { ...run, row, inputs: createInput(run.deps) }
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('has its box read once as a turn begins, under the pane\'s write lock, and not again once it is empty', async () => {
    const run = marked()
    const lockWrite = vi.spyOn(run.inputs.deviceInput, 'legacyWrite')
    run.setPane(box(''))
    run.inputs.input.onTurnStarted('a1', 'words from before')
    await pass(0)
    expect(run.deps.terminal.captureTerminal).toHaveBeenCalledTimes(1)
    expect(lockWrite.mock.calls.map(([id]) => id)).toEqual(['a1'])
    expect(run.row).not.toHaveProperty('wordsInBox')
    run.inputs.input.onTurnStarted('a1', 'the next turn')
    await pass(0)
    expect(run.deps.terminal.captureTerminal).toHaveBeenCalledTimes(1)
    expect(lockWrite).toHaveBeenCalledTimes(1)
    run.inputs.input.forget('a1')
  })

  it('makes the next message wait, its sender told why, until the box is empty', async () => {
    const run = marked()
    run.inputs.submitAgent('a1', 'the next ask')
    await pass(3_000)
    expect(run.deps.clients.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', payload: { message: wordsBehindText('claude') } }))
    expect(run.calls).toEqual([])
    run.setPane(box(''))
    await pass(2_000)
    expect(run.calls).toEqual(['submit a1 the next ask'])
    run.inputs.input.forget('a1')
  })

  it('that the registry no longer takes fails nothing: the message is typed, and the log names the failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = marked({ markWordsInBox: () => { throw new RegistryPersistenceUnavailable('registry is closing') } })
    run.setPane(box(''))
    run.inputs.submitAgent('a1', 'the next ask')
    await pass(1_000)
    expect(run.calls).toEqual(['submit a1 the next ask'])
    expect(warn.mock.calls.flat().filter((line) => String(line).includes('RegistryPersistenceUnavailable'))).toHaveLength(1)
    run.inputs.input.forget('a1')
  })

  it('is not marked when the registry no longer takes it, and the log says the mark is not set', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const row = { ...agents.get('a1')!, processIdentity: { pid: 1, executable: '/fixture/claude', startMarker: 'one' } } as RegisteredSession
    const run = deps({ resolve: () => row, markWordsInBox: () => { throw new RegistryPersistenceUnavailable('registry is closing') } })
    sessionInputDeps(run.deps, () => lock([])).left!.keep('a1', 'private words')
    expect(warn.mock.calls).toEqual([['[inject] a1 left in box · mark not set · RegistryPersistenceUnavailable']])
  })
})

/** The box of a prompt a Stop put back, cleared for the message that takes its place (#6252): what each read of it shows, in turn, the
 *  last repeated, and what its keys are answered. The whole of it over a real pane is leftInBox.spec.ts's. */
describe('a box cleared for the message that replaces its words', () => {
  type Shown = 'ours' | 'empty' | 'open' | 'other' | 'unread' | 'throws'
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  async function replacing(shown: Shown[], { keys = ['Escape', 'Escape'], refused }: { keys?: string[] | null, refused?: number } = {}) {
    const log = vi.spyOn(console, 'log').mockReset().mockImplementation(() => {})
    const run = deps(), used: boolean[] = [], pressed: string[] = []
    let now: Shown = shown[0]!
    run.deps.terminal.captureTerminal = vi.fn(async () => { now = shown.length > 1 ? shown.shift()! : shown[0]!; return now === 'unread' ? null : READY_PANE })
    run.deps.readScreen = async (_session, capture) => capture === null ? null
      : ({ messageHold: now === 'open' ? 'menu_open' : null, pane: { draft: false, idle: true } }) as unknown as ScreenReading
    run.deps.submission = { ...inlineSubmission, policy: () => (keys ? { clearKeys: keys } : undefined) as unknown as SubmissionPolicy,
      read: async () => {
        if (now === 'throws') throw new Error('worker gone')
        return { draft: false, composer: true, nativeDraft: 'clear', box: now === 'empty' ? 'empty' : 'own', exact: now === 'ours' } as SubmissionReading
      } }
    run.deps.terminal.keyTerminalAction = vi.fn(async (_id: string, key: string) => {
      if (pressed.length === refused) return terminalActionNotStarted('key refused')
      pressed.push(key)
      return ok
    })
    const written = messageWriter(run.deps)('a1', 'the next ask', undefined, undefined, undefined,
      { text: 'words put back', still: () => true, used: (keysIn) => { used.push(keysIn) }, cleared: () => {} })
    await vi.advanceTimersByTimeAsync(5_000)
    const said = log.mock.calls.flat().map(String).filter((line) => line.includes('replaced')).map((line) => line.replace('[inject] a1 ', ''))
    return { result: await written, used, pressed, said, typed: run.calls }
  }
  const typed = ['submit a1 the next ask']

  it.each<[string, string[] | null]>([['no policy', null], ['no key that clears', []]])('is left as it is for an engine with %s', async (_what, keys) => {
    expect(await replacing(['ours'], { keys })).toEqual({ result: ok, used: [], pressed: [], said: [], typed })
  })

  it.each<[Shown, string]>([['throws', 'box unread'], ['other', 'not exact']])('gets no key when its first look finds it %s', async (first, why) => {
    expect(await replacing([first, 'empty'])).toEqual({ result: ok, used: [false], pressed: [], said: [`not replaced · ${why}`], typed })
  })

  it('gets no key under a dialog, or unread at its first look, and the message is not typed', async () => {
    expect(await replacing(['open'])).toEqual({ result: terminalActionNotStarted('menu_open'), used: [false], pressed: [], said: ['not replaced · dialog open'], typed: [] })
    expect(await replacing(['unread'])).toMatchObject({ result: terminalActionNotStarted('screen_unreadable'), pressed: [], said: ['not replaced · box unread'] })
  })

  it('whose first key is refused was not touched: the message goes on, and it may be cleared again', async () => {
    expect(await replacing(['ours'], { refused: 0 })).toEqual({ result: ok, used: [], pressed: [], said: [], typed })
  })

  it('whose second key is refused with nothing come between keeps its words, and the message is not typed', async () => {
    expect(await replacing(['ours'], { refused: 1 })).toEqual({ result: terminalActionNotStarted('box_not_empty'), used: [true], pressed: ['Escape'],
      said: ['not replaced · key refused between keys'], typed: [] })
  })

  it('gets no second key under a dialog the first opened', async () => {
    expect(await replacing(['ours', 'open'])).toEqual({ result: terminalActionNotStarted('menu_open'), used: [true], pressed: ['Escape'],
      said: ['not replaced · dialog open between keys'], typed: [] })
  })

  it('not read after its last key is no empty box: the message is not typed', async () => {
    expect(await replacing(['ours', 'ours', 'unread'])).toEqual({ result: terminalActionNotStarted('screen_unreadable'), used: [true],
      pressed: ['Escape', 'Escape'], said: ['not replaced · box unread after clear'], typed: [] })
  })
})

describe('message', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  // The native-turn record that read it went with #3901: an input context a window still sends is taken and goes nowhere.
  it('writes a message that names an input context as any other, and passes the context on to nothing', async () => {
    const promptTyped = vi.fn(), run = deps({ promptTyped }), inputs = createInput(run.deps)
    inputs.messageRequest({ agentId: 'a1', content: 'Scoped composed input', inputContext: 'conversation-input-context' })
    await vi.waitFor(() => expect(promptTyped).toHaveBeenCalledOnce())
    expect(promptTyped.mock.calls[0]).toEqual([agents.get('a1'), READY_PANE, expect.any(Object)])
    inputs.input.forget('a1')
    const plain = vi.fn(), request = createMessageRequest(plain)
    request({ agentId: 'a1', content: 'Unscoped', inputContext: { user: 'untrusted' } })
    expect(plain.mock.calls).toEqual([['a1', 'Unscoped', undefined, undefined, null]])
    // An observer is optional.
    expect(await messageWriter(deps().deps)('a1', 'Without observer')).toEqual(ok)
  })

  it('writes what a person typed into the agent the frame names, and reads no tab an older window still names', () => {
    const typed = vi.fn()
    const inputs = createInput({ ...deps().deps, typed })
    const submit = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.messageRequest({ content: 'hello', agentId: 's1', tabId: 'swarm-a' })
    expect(submit.mock.calls).toEqual([['a1', 'hello', undefined, undefined, null]])
    // The person sent it: a harness another agent started is theirs from then on (services/agentCleanup.ts).
    expect(typed).toHaveBeenCalledWith('s1')
  })

  it('writes into an agent whatever engine its sender saw there', () => {
    const inputs = createInput(deps().deps)
    const submit = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const engine of ['claude', 'codex', 'terminal', 'no-such-engine']) inputs.messageRequest({ content: 'hello', agentId: 'a1', engine })
    expect(submit.mock.calls).toEqual(Array(4).fill(['a1', 'hello', undefined, undefined, null]))
  })

  it('names the agent by agent id or session id, and drops a frame with no text or no agent', () => {
    const submit = vi.fn()
    const message = createMessageRequest(submit)
    message({ content: 'hi', agentId: 'a1', sessionId: 's1' })
    message({ content: 'hi', sessionId: 's1' })
    message({ content: 'in a tab', agentId: 'a1', tabId: 'swarm-a' })
    message({ content: '', agentId: 'a1' })
    message({ content: 'nobody to type into' })
    message({ agentId: 'a1' })
    expect(submit.mock.calls).toEqual([['a1', 'hi', undefined, undefined, null], ['s1', 'hi', undefined, undefined, null],
      ['a1', 'in a tab', undefined, undefined, null]])
  })

  it('hands what became of it to its measurement: a dropped frame is invalid, a kept one carries the receipt down', () => {
    const submit = vi.fn(), receipt = vi.fn()
    const message = createMessageRequest(submit)
    message({ content: '', agentId: 'a1' }, receipt)
    message({ content: 'nobody to type into' }, receipt)
    expect(receipt.mock.calls).toEqual([['invalid'], ['invalid']])
    message({ content: 'hi', agentId: 'a1' }, receipt)
    message({ content: 'scoped', agentId: 'a1', inputContext: 'conversation-input-context' }, receipt)
    expect(submit.mock.calls).toEqual([['a1', 'hi', receipt, undefined, null], ['a1', 'scoped', receipt, undefined, null]])
    expect(receipt).toHaveBeenCalledTimes(2)

    const inputs = createInput(deps().deps)
    const into = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.messageRequest({ content: 'hello', agentId: 's1' }, receipt)
    inputs.messageRequest({ content: 'hello', agentId: 's1', inputContext: 'conversation-input-context' }, receipt)
    expect(into.mock.calls).toEqual([['a1', 'hello', undefined, receipt, null], ['a1', 'hello', undefined, receipt, null]])
  })

  // #6217: only an app that marks its own puts says so, and only it is weighed against them: its message carries who
  // sent it. Any other value reads as an older app's, which said nothing: an app's message all the same (null), counted as one.
  it('marksPuts true carries its client; any other value is no field', () => {
    const submit = vi.fn(), message = createMessageRequest(submit)
    message({ content: 'hi', agentId: 'a1', marksPuts: true }, undefined, 'identity-a')
    message({ content: 'hi', agentId: 'a1', marksPuts: true }, undefined, 'local')
    message({ content: 'hi', agentId: 'a1', marksPuts: true }, undefined, null)
    for (const marksPuts of [false, 'true', 1, null, {}]) message({ content: 'hi', agentId: 'a1', marksPuts }, undefined, 'identity-a')
    message({ content: 'hi', agentId: 'a1' }, undefined, 'identity-a')
    expect(submit.mock.calls.map((call) => call[4])).toEqual([{ client: 'identity-a' }, { client: 'local' }, { client: null }, ...Array(6).fill(null)])

    const inputs = createInput(deps().deps)
    const into = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.messageRequest({ content: 'hello', agentId: 's1', marksPuts: true }, undefined, 'identity-a')
    inputs.messageRequest({ content: 'hello', agentId: 's1', marksPuts: 'yes' }, undefined, 'identity-a')
    expect(into.mock.calls.map((call) => call[4])).toEqual([{ client: 'identity-a' }, null])
  })

  // #6217: `hold · unsaid` counts an older app's messages, typed into the box as it stands. A turn the core sends itself (an
  // experiment's `turns.send`, which reaches the pane by backend.onMessage with no delivery id) is no app's message.
  it('an internal turn logs no unsaid', async () => {
    vi.useFakeTimers()
    const run = deps(), inputs = createInput(run.deps)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.submitAgent('a1', 'from an experiment')
    await vi.advanceTimersByTimeAsync(5_000)
    inputs.messageRequest({ content: 'from an older app', agentId: 'a1' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual(['submit a1 from an experiment', 'submit a1 from an older app'])
    expect(log.mock.calls.map((line) => line.join(' ')).filter((line) => line.includes('hold · unsaid'))).toHaveLength(1)
    inputs.input.forget('a1')
  })
})

/** The app that sent a message hears what became of it (#6057): `message_outcome`, for a `message` that carries an id. */
describe('what became of a message, told to the app that sent it', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const messageId = 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45'
  const NOT_DELIVERED = 'The message could not be delivered to the agent.'
  const NOT_CONFIRMED = 'The message delivery could not be confirmed. Check the agent before trying again.'
  const frame = (state: string, message?: string, agentId = 'a1', question?: { id?: string }) =>
    ({ type: 'message_outcome', agentId, dbSessionId: agentId, payload: { messageId, state, ...(message ? { message } : {}), ...(question ? { question } : {}) } })

  /** A message sent with an id, and the receipt its way into the pane was given. */
  const sent = (payload: Record<string, unknown> = { agentId: 's1', content: 'hello', messageId }) => {
    const run = deps(), inputs = createInput(run.deps), usage = vi.fn()
    const submit = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.messageRequest(payload, usage)
    return { usage, receipt: submit.mock.calls[0]?.[3], told: () => vi.mocked(run.deps.clients.send).mock.calls.map(([told]) => told), dial: run.deps.clients.sendCommander }
  }

  it.each<[MessageOutcome, string, string?]>([
    ['started', 'sent'], ['taken', 'sent'],
    ['agent_gone', 'refused', 'gone'], ['runtime_gone', 'refused', 'not running'], ['held', 'refused', 'a dialog'], ['not_submitted', 'refused', 'not accepted'],
    ['paste_failed', 'refused', 'not pasted'], ['queue_full', 'refused', 'too many'], ['queue_expired', 'refused', 'too long'],
    ['withheld', 'in_prompt', 'press Enter there'],
    ['ambiguous', 'unknown', 'check the agent'], ['ambiguous', 'unknown'], ['prompt_mismatch', 'unknown'], ['turn_ended', 'unknown'],
    ['cancelled', 'cancelled'],
  ])('each outcome is one message_outcome with its state and words: %s is %s (%s)', (outcome, state, words) => {
    const { usage, receipt, told, dial } = sent()
    expect(receipt!.id).toBe(messageId)
    receipt!(outcome, words)
    expect(told()).toEqual([frame(state, words)])
    expect(dial).not.toHaveBeenCalled()
    // The count, as before there were words.
    expect(usage.mock.calls).toEqual([[outcome]])
  })

  it('one a running turn took is sent at once, and its count still comes at the turn\'s end', () => {
    const { usage, receipt, told } = sent()
    receipt!.became!('sent')
    expect(told()).toEqual([frame('sent')])
    expect(usage).not.toHaveBeenCalled()
    receipt!('taken')
    expect(told()).toEqual([frame('sent')])
    expect(usage.mock.calls).toEqual([['taken']])
  })

  it('why one waits is told before its ending, and is counted as nothing', () => {
    const { usage, receipt, told } = sent()
    receipt!.waits!('for a permission')
    receipt!.waits!('for the person')
    receipt!('started')
    expect(told()).toEqual([frame('waiting', 'for a permission'), frame('waiting', 'for the person'), frame('sent')])
    expect(usage.mock.calls).toEqual([['started']])
  })

  it('a count that fails costs the app nothing', () => {
    const { usage, receipt, told } = sent()
    usage.mockImplementation(() => { throw new Error('no gateway') })
    expect(() => receipt!('started')).toThrow('no gateway')
    expect(told()).toEqual([frame('sent')])
  })

  it.each([undefined, '', 'x', 7])('a message without a UUID for its id says nothing new: %s', (id) => {
    const { usage, receipt, told } = sent({ agentId: 's1', content: 'hello', messageId: id })
    expect(receipt).toBe(usage)
    const dropped = sent({ agentId: 's1', content: '', messageId: id })
    expect(dropped.usage.mock.calls).toEqual([['invalid']])
    expect([told(), dropped.told()]).toEqual([[], []])
  })

  it('an empty message or one with no target is refused with words', () => {
    const empty = sent({ agentId: 'a1', content: '', messageId })
    expect(empty.told()).toEqual([frame('refused', NOT_DELIVERED)])
    const nowhere = sent({ content: 'hello', messageId })
    expect(nowhere.told()).toEqual([frame('refused', NOT_DELIVERED, '')])
    for (const { usage, receipt } of [empty, nowhere]) {
      expect(usage.mock.calls).toEqual([['invalid']])
      expect(receipt).toBeUndefined()
    }
  })

  it('a refused message is told where its error is, and logs no text, words or id', async () => {
    const lines: string[] = []
    for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation((...line) => { lines.push(line.join(' ')) })
    const words = 'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.'
    const refused = deps(), inputs = createInput(refused.deps)
    refused.setPane(CLAUDE_PERMISSION)
    inputs.messageRequest({ agentId: 'a1', content: 'the private words', messageId }, () => {})
    await vi.waitFor(() => expect(refused.deps.clients.send).toHaveBeenCalledTimes(2))
    expect(vi.mocked(refused.deps.clients.send).mock.calls.map(([told]) => told)).toEqual([
      frame('refused', words, 'a1', {}), { type: 'error', agentId: 'a1', dbSessionId: 'a1', payload: { message: words } }])
    const taken = deps(), into = createInput(taken.deps)
    into.messageRequest({ agentId: 'a1', content: 'the private words', messageId }, () => {})
    await vi.waitFor(() => expect(into.input.awaitingConfirmation('a1')).toBe(true))
    into.input.onTurnStarted('a1', 'the private words')
    expect(taken.deps.clients.send).toHaveBeenCalledExactlyOnceWith(frame('sent'))
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toMatch(new RegExp(`private words|asking for permission|${messageId.slice(0, 8)}`))
    inputs.input.forget('a1')
    into.input.forget('a1')
  })

  // So the app lets the refusal's line go with the question it names, and not with another (#6124).
  it.each<[string, string, string, string | null | undefined, { id?: string } | undefined]>([
    ['a permission, its question known', 'a1', CLAUDE_PERMISSION, 'r1', { id: 'r1' }],
    ['Codex\'s question, known', 'cx', fixture('question-codex.txt'), 'r1', { id: 'r1' }],
    ['a permission not told to the apps yet', 'a1', CLAUDE_PERMISSION, null, {}],
    ['a permission, with nothing to ask of it', 'a1', CLAUDE_PERMISSION, undefined, {}],
    ['another screen, a question open or not', 'cx', CODEX_BROWSING_SCROLLBACK, 'r1', undefined],
  ])('refused, it names the open question: %s', async (_what, agentId, pane, open, question) => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
    const openRequestId = vi.fn((_agentId: string) => open ?? null)
    const run = deps(open === undefined ? {} : { openRequestId }), inputs = createInput(run.deps)
    run.setPane(pane)
    inputs.messageRequest({ agentId, content: 'hello', messageId }, () => {})
    await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalledTimes(2))
    expect(vi.mocked(run.deps.clients.send).mock.calls[0]).toEqual([frame('refused', expect.any(String), agentId, question)])
    if (question?.id) expect(openRequestId.mock.calls).toEqual([[agentId]])
    inputs.input.forget(agentId)
  })

  it('refused by a full queue, it names no question, though one is open', () => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
    const run = deps({ openRequestId: () => 'r1' }), inputs = createInput(run.deps)
    inputs.input.setTurnOpen('cc', true)
    for (let i = 0; i < 8; i++) inputs.messageRequest({ agentId: 'cc', content: `before it ${i}` })
    inputs.messageRequest({ agentId: 'cc', content: 'hello', messageId })
    expect(vi.mocked(run.deps.clients.send).mock.calls[0]).toEqual([frame('refused', expect.any(String), 'cc')])
    inputs.input.forget('cc')
  })

  // The box as each engine's own screen draws it, read right before the paste (#6124).
  describe('typed behind the person\'s draft', () => {
    const real = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')
    const CLAUDE_DRAFT = real('claude', 'multiline-draft-dialog-words-2.1.339-100x30.txt')
    const CLAUDE_WORDS = 'please look at the deploy script before tomorrow\nit asks Do you want to proceed? before each step\nand the last line says Do you want to allow it'
    const CODEX_DRAFT = real('codex', 'codex-0.175.0-draft-100x30.txt')

    // #6217: typed into the box as it stood, the message joined the draft and both went as one prompt (real Claude Code, Codex
    // and agy, 9 of 9). From an app that marks its own puts, over a draft none of them made (the box known empty since the last
    // turn), it waits for the box to be sent or cleared, the app told once why, and goes once the box is empty.
    const marked = { marksPuts: true }
    /** The box known empty: a turn ran, and nothing was put there since but by hand. */
    const known = (inputs: ReturnType<typeof createInput>, agentId: string) => { inputs.input.onTurnStarted(agentId, 'an earlier ask'); inputs.input.onTurnEnded(agentId) }
    it.each([
      ['Claude Code', 'a1', CLAUDE_DRAFT, CLAUDE_WORDS, READY_PANE, undefined, 'the computer'],
      ['Codex', 'cx', CODEX_DRAFT, 'fix the login bug', real('codex', 'codex-0.175.0-idle-100x30.txt'), () => 'Studio', 'Studio'],
    ])('it waits, the draft untouched and nothing of it logged, then is sent into the emptied box: %s', async (_name, agentId, pane, draft, empty, computerName, where) => {
      const lines: string[] = []
      for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation((...line) => { lines.push(line.join(' ')) })
      const run = deps(computerName ? { computerName } : {}), inputs = createInput(run.deps)
      run.setPane(pane)
      known(inputs, agentId)
      inputs.messageRequest({ agentId, content: 'ok, go', messageId, ...marked }, () => {}, 'identity-phone')
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalled())
      expect(vi.mocked(run.deps.clients.send).mock.calls).toEqual([[frame('waiting', `Waiting: a prompt is half typed on ${where}.`, agentId)]])
      expect(run.calls).toEqual([])
      // The person sent or cleared it there.
      run.setPane(empty)
      await vi.waitFor(() => expect(inputs.input.awaitingConfirmation(agentId)).toBe(true), { timeout: 3_000 })
      inputs.input.onTurnStarted(agentId, 'ok, go')
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalledTimes(2))
      expect(vi.mocked(run.deps.clients.send).mock.calls[1]).toEqual([frame('sent', undefined, agentId)])
      expect(run.calls).toEqual([`submit ${agentId} ok, go`])
      expect(lines.length).toBeGreaterThan(0)
      for (const row of draft.split('\n')) expect(lines.join('\n')).not.toContain(row)
      inputs.input.forget(agentId)
    })

    it('a Stop while it waits: never typed, though the box empties', async () => {
      for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
      const run = deps(), inputs = createInput(run.deps)
      run.setPane(CLAUDE_DRAFT)
      known(inputs, 'a1')
      inputs.input.setTurnOpen('a1', true)
      inputs.messageRequest({ agentId: 'a1', content: 'ok, go', messageId, ...marked }, () => {}, 'identity-phone')
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalled())
      await inputs.input.cancel('a1')
      run.setPane(READY_PANE)
      // An idle box under a draft shows no turn for #6216's Stop to end: no key goes in, and the message is refused.
      const stopped = 'Not sent: you pressed Stop while it waited.'
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalledWith(frame('refused', stopped)), { timeout: 3_000 })
      // Refused at its write's end: the box emptied, and nothing was pressed or typed into it.
      expect(run.calls).toEqual([])
      inputs.input.forget('a1')
    })

    it('a marked message sent again under its id while it waits is typed once', async () => {
      for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
      const run = deps(), inputs = createInput(run.deps), usage = vi.fn(), copied = vi.fn()
      run.setPane(CLAUDE_DRAFT)
      known(inputs, 'a1')
      inputs.messageRequest({ agentId: 'a1', content: 'ok, go', messageId, ...marked }, usage, 'identity-phone')
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalled())
      inputs.messageRequest({ agentId: 's1', content: 'ok, go', messageId, ...marked }, copied, 'identity-phone')
      const waiting = frame('waiting', 'Waiting: a prompt is half typed on the computer.')
      // The copy hears why the first waits, and no more: the one ending answers for both.
      expect(vi.mocked(run.deps.clients.send).mock.calls).toEqual([[waiting], [waiting]])
      run.setPane(READY_PANE)
      await vi.waitFor(() => expect(inputs.input.awaitingConfirmation('a1')).toBe(true), { timeout: 3_000 })
      inputs.input.onTurnStarted('a1', 'ok, go')
      await vi.waitFor(() => expect(run.deps.clients.send).toHaveBeenCalledTimes(3))
      expect(vi.mocked(run.deps.clients.send).mock.calls).toEqual([[waiting], [waiting], [frame('sent')]])
      // A copy that had queued would be typed ahead of the next message.
      inputs.input.onTurnEnded('a1')
      inputs.messageRequest({ agentId: 'a1', content: 'and then', ...marked }, () => {}, 'identity-phone')
      await vi.waitFor(() => expect(run.calls).toContain('submit a1 and then'), { timeout: 3_000 })
      expect(run.calls).toEqual(['submit a1 ok, go', 'submit a1 and then'])
      expect(usage.mock.calls).toEqual([['started']])
      expect(copied).not.toHaveBeenCalled()
      inputs.input.forget('a1')
    })

    it('the pane is kept with the message only when its box held a draft its engine\'s reader reads', async () => {
      const run = deps(), write = messageWriter(run.deps)
      const typedOver = async (agentId: string, pane: string) => { run.setPane(pane); return write(agentId, 'ok, go') }
      expect(await typedOver('a1', CLAUDE_DRAFT)).toEqual({ ...ok, over: CLAUDE_DRAFT })
      expect(await typedOver('cx', CODEX_DRAFT)).toEqual({ ...ok, over: CODEX_DRAFT })
      expect(await typedOver('a1', READY_PANE)).toEqual(ok)
      expect(await typedOver('cx', real('codex', 'codex-0.175.0-idle-100x30.txt'))).toEqual(ok)
      // Capped, its first rows are out of the box.
      expect(await typedOver('a1', real('claude', 'capped-draft-2.1.339-60x40.txt'))).toEqual(ok)
    })
  })

  // #6217: words the box reads as exactly the app's own unsent or put-back words are the app's, whatever key put them back; a
  // message that goes in with them tells each earlier one whose words went with it `sent`, once.
  describe('joined with the app\'s own earlier words', () => {
    const FIRST = '0c9d3a52-5b8e-4f1a-9d2c-7e6b4a1f3c80', NEXT = '6a1e0b7d-2c4f-4e9a-8b3d-5f7c9e2a1d64'
    const claudeBox = (words: string) => `────────────\n❯ ${words}\n────────────\n  ? for shortcuts`
    const codex = (name: string) => readFileSync(new URL(`../engines/codex/__fixtures__/codex-0.175.0-${name}-100x30.txt`, import.meta.url), 'utf8')
    /** What each of the two messages was told, in order, by its state alone. */
    const states = (run: ReturnType<typeof deps>, id: string) => vi.mocked(run.deps.clients.send).mock.calls
      .map(([told]) => told as { payload: { messageId?: string; state?: string } }).filter(({ payload }) => payload.messageId === id).map(({ payload }) => payload.state)
    const send = (inputs: ReturnType<typeof createInput>, agentId: string, content: string, messageId: string) =>
      inputs.messageRequest({ agentId, content, messageId, marksPuts: true }, () => {}, 'identity-phone')
    /** The first went in, and its words stand in the box again, by a key typed on the computer: its turn's end comes. */
    const ways = {
      // Codex queued it in a running turn; a No to its approval, pressed on the computer, gave its queue back to the box.
      'still in the box': { agentId: 'cx', first: 'fix the login bug', empty: codex('idle'), back: codex('draft'),
        typed: async (run: ReturnType<typeof deps>, inputs: ReturnType<typeof createInput>) => {
          inputs.input.setTurnOpen('cx', true)
          send(inputs, 'cx', 'fix the login bug', FIRST)
          await vi.waitFor(() => expect(states(run, FIRST)).toEqual(['sent']))
        } },
      // Claude Code began a turn with it; an Escape before its first word, typed on the computer, put it back in the box.
      'put back': { agentId: 'a1', first: 'what colour paint do we have?', empty: READY_PANE, back: claudeBox('what colour paint do we have?'),
        typed: async (run: ReturnType<typeof deps>, inputs: ReturnType<typeof createInput>) => {
          send(inputs, 'a1', 'what colour paint do we have?', FIRST)
          await vi.waitFor(() => expect(inputs.input.awaitingConfirmation('a1')).toBe(true))
          inputs.input.onTurnStarted('a1', 'what colour paint do we have?')
          expect(states(run, FIRST)).toEqual(['sent'])
        } },
    }
    const joined = async (way: keyof typeof ways) => {
      for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
      // The engine's readings of each turn's record, to wait for them all before saying nothing more came.
      const echo = vi.fn(inlineSubmission.echo)
      const run = deps({ submission: { ...inlineSubmission, echo } }), inputs = createInput(run.deps), { agentId, first, empty, back, typed } = ways[way]
      run.setPane(empty)
      inputs.input.onTurnStarted(agentId, 'an earlier ask')
      inputs.input.onTurnEnded(agentId)
      await typed(run, inputs)
      inputs.input.personTyped(agentId)
      run.setPane(back)
      inputs.input.onTurnEnded(agentId)
      /** Every reading asked so far answered, and what each answer starts run. */
      const settled = async () => {
        await Promise.all(echo.mock.results.map(({ value }) => value))
        await new Promise((resolve) => setImmediate(resolve))
      }
      return { run, inputs, agentId, first, settled }
    }

    it.each(['still in the box', 'put back'] as const)('a message that goes in with an earlier one\'s words, put back or still in the box, tells that one sent, once; a copy sent again hears sent: %s', async (way) => {
      const { run, inputs, agentId, first } = await joined(way)
      send(inputs, agentId, 'paint the fence', NEXT)
      await vi.waitFor(() => expect(run.calls).toContain(`submit ${agentId} paint the fence`))
      inputs.input.onTurnStarted(agentId, `${first}paint the fence`)
      await vi.waitFor(() => expect(states(run, NEXT)).toEqual(['sent']))
      expect(states(run, FIRST)).toEqual(['sent'])
      send(inputs, agentId, first, FIRST)
      expect(states(run, FIRST)).toEqual(['sent', 'sent'])
      expect(run.calls.filter((call) => call.startsWith('submit'))).toEqual([`submit ${agentId} ${first}`, `submit ${agentId} paint the fence`])
      inputs.input.forget(agentId)
    })

    // Phone 105 on Claude Code (and 0.7.98): the turn read "…have?paint the fence", and the app was told it may not have been sent,
    // so it put the message back in its box for a second send. Claude Code may record it inside its envelope, and read it while
    // the message's write is still answering.
    const wrapped = (prompt: string) => `<pasted_content id="7f3a">\n${prompt}\n</pasted_content id="7f3a">`
    it.each<[string, (prompt: string) => string, boolean]>([
      ['its turn read after its write', (prompt) => prompt, false],
      ['recorded wrapped', wrapped, false],
      ['recorded wrapped, read during its write', wrapped, true],
    ])('a message read joined with the app\'s own put-back words is told sent, and so is the earlier one, each once; neither is put back: %s', async (_how, recorded, during) => {
      const { run, inputs, agentId, first, settled } = await joined('put back')
      const prompt = recorded(`${first}paint the fence`)
      if (during) {
        vi.mocked(run.deps.terminal.submitTerminalAction).mockImplementation(async (id: string, text: string) => {
          run.calls.push(`submit ${id} ${text}`)
          if (text === 'paint the fence') inputs.input.onTurnStarted(agentId, prompt)
          return ok
        })
      }
      send(inputs, agentId, 'paint the fence', NEXT)
      await vi.waitFor(() => expect(run.calls).toContain(`submit ${agentId} paint the fence`))
      if (!during) inputs.input.onTurnStarted(agentId, prompt)
      await vi.waitFor(() => expect(states(run, NEXT)).toEqual(['sent']))
      // Nothing more comes of either, the turn's end included.
      inputs.input.onTurnEnded(agentId)
      await settled()
      expect([states(run, FIRST), states(run, NEXT)]).toEqual([['sent'], ['sent']])
      inputs.input.forget(agentId)
    })

    // The first was typed into a running turn and may be nowhere; the second's own turn ran, and its words alone came back.
    it.each<[string, boolean]>([['typed over by the person', true], ['its paste only may have gone in', false]])(
      'one queued before the words put back is not told sent with them: %s', async (_how, typedOver) => {
        for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
        const run = deps(), inputs = createInput(run.deps), SECOND = '2b7f4c1e-8d3a-4b6c-9e5f-1a0d7c3b9f42'
        run.setPane(READY_PANE)
        inputs.input.setTurnOpen('a1', true)
        vi.mocked(run.deps.terminal.submitTerminalAction).mockImplementation(async (id: string, text: string) => {
          run.calls.push(`submit ${id} ${text}`)
          // Its engine says it took each, a moment after, as Claude Code's prompt hook does (core/main.ts `onPromptHook`).
          setTimeout(() => inputs.input.promptTaken('a1'))
          if (text !== 'fix the gate') return ok
          if (!typedOver) return { state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' }
          inputs.input.personTyped('a1')
          return ok
        })
        send(inputs, 'a1', 'fix the gate', FIRST)
        await vi.waitFor(() => expect(inputs.input.awaitingConfirmation('a1')).toBe(true))
        send(inputs, 'a1', 'paint the fence', SECOND)
        await vi.waitFor(() => expect(states(run, SECOND)).toEqual(['sent']))
        inputs.input.onTurnEnded('a1')
        inputs.input.onTurnStarted('a1', 'paint the fence')
        inputs.input.personTyped('a1')
        run.setPane(claudeBox('paint the fence'))
        inputs.input.onTurnEnded('a1')
        send(inputs, 'a1', ' and the door', NEXT)
        await vi.waitFor(() => expect(run.calls).toContain('submit a1  and the door'))
        inputs.input.onTurnStarted('a1', 'paint the fence and the door')
        await vi.waitFor(() => expect(states(run, NEXT)).toEqual(['sent']))
        expect([states(run, FIRST), states(run, SECOND)]).toEqual([['unknown'], ['sent']])
        inputs.input.forget('a1')
      })
  })

  it('a copy of one already sent is answered sent, typed once and counted once', async () => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
    const run = deps(), inputs = createInput(run.deps), usage = vi.fn(), copied = vi.fn()
    inputs.messageRequest({ agentId: 'a1', content: 'hello', messageId }, usage)
    await vi.waitFor(() => expect(inputs.input.awaitingConfirmation('a1')).toBe(true))
    inputs.input.onTurnStarted('a1', 'hello')
    inputs.messageRequest({ agentId: 's1', content: 'hello', messageId }, copied)
    expect(vi.mocked(run.deps.clients.send).mock.calls).toEqual([[frame('sent')], [frame('sent')]])
    expect(run.deps.terminal.submitTerminalAction).toHaveBeenCalledOnce()
    expect(usage.mock.calls).toEqual([['started']])
    expect(copied).not.toHaveBeenCalled()
    inputs.input.forget('a1')
  })

  describe('a cloud harness answers from its service', () => {
    const cloud = (result: CloudResult = { ok: true }) => {
      const run = deps(), inputs = createInput(run.deps)
      let answer = () => {}
      const deliver = vi.fn(() => new Promise<CloudResult>((resolve) => { answer = () => resolve(result) }))
      const message = createCloudMessage({ owns: (id) => id === 'cloud-1', deliver, take: (id, receipt) => inputs.input.take(id, receipt), told: inputs.told })
      return { message, deliver, take: inputs.input, send: run.deps.clients.send, answer: async () => { answer(); await Promise.resolve(); await Promise.resolve() } }
    }

    it.each<[CloudResult, string, string?]>([
      [{ ok: true, detail: 'queued there' }, 'sent'],
      // Off, failing, or slower than the core or its service waits: it may have taken it, so its "Try again" is not said.
      [{ ok: false, error: 'SERVICE_UNAVAILABLE', detail: 'Not running here. Try again in a moment.' }, 'unknown', NOT_CONFIRMED],
      [{ ok: false, error: 'SERVICE_UNAVAILABLE' }, 'unknown', NOT_CONFIRMED],
      [{ ok: false, error: 'UNREACHABLE', detail: 'It could not be reached. Try again.' }, 'unknown', NOT_CONFIRMED],
      [{ ok: false, error: 'STOPPED', detail: 'It is stopped.' }, 'refused', 'It is stopped.'],
      [{ ok: false, error: 'STOPPED' }, 'refused', NOT_DELIVERED],
    ])('%j is %s', async (result, state, words) => {
      const t = cloud(result)
      expect(t.message({ agentId: 'cloud-1', content: 'hello', messageId })).toBe(true)
      expect(t.deliver.mock.calls).toEqual([['cloud-1', 'hello']])
      expect(t.send).not.toHaveBeenCalled()
      await t.answer()
      expect(t.send).toHaveBeenCalledExactlyOnceWith(frame(state, words, 'cloud-1'))
      expect(t.take.take('cloud-1', Object.assign(vi.fn(), { id: messageId })) === null).toBe(state === 'sent')
    })

    it('a copy of one already sent is answered sent, and not delivered', async () => {
      const t = cloud()
      t.message({ agentId: 'cloud-1', content: 'hello', messageId })
      await t.answer()
      expect(t.message({ agentId: 'cloud-1', content: 'hello', messageId })).toBe(true)
      expect(t.deliver).toHaveBeenCalledOnce()
      expect(vi.mocked(t.send).mock.calls).toEqual([[frame('sent', undefined, 'cloud-1')], [frame('sent', undefined, 'cloud-1')]])
    })

    it('the same id twice is delivered once', async () => {
      const t = cloud()
      for (let i = 0; i < 2; i++) expect(t.message({ sessionId: 'cloud-1', content: 'hello', messageId })).toBe(true)
      expect(t.deliver).toHaveBeenCalledOnce()
      await t.answer()
      expect(t.send).toHaveBeenCalledExactlyOnceWith(frame('sent', undefined, 'cloud-1'))
    })

    it('without an id it is delivered, each time, and says nothing', async () => {
      const t = cloud({ ok: false, error: 'STOPPED' })
      t.message({ agentId: 'cloud-1', content: 'hello' })
      t.message({ agentId: 'cloud-1' })
      expect(t.deliver.mock.calls).toEqual([['cloud-1', 'hello'], ['cloud-1', '']])
      await t.answer()
      expect(t.send).not.toHaveBeenCalled()
    })

    it('one for any other harness is not its, and its id is left free', () => {
      const t = cloud()
      expect(t.message({ agentId: 'a1', content: 'hello', messageId })).toBe(false)
      expect(t.message({ content: 'hello', messageId })).toBe(false)
      expect(t.deliver).not.toHaveBeenCalled()
      expect(t.take.take('a1', Object.assign(vi.fn(), { id: messageId }))).not.toBeNull()
    })

    // #6162: it has no box to paste a picture into, and its words alone would be half the message.
    it.each([[['/kept/picture-a.png']], [['kept/picture-a.png']]])('one with pictures is refused whole, and not delivered: %j', (pictures) => {
      const t = cloud()
      expect(t.message({ agentId: 'cloud-1', content: 'hello', messageId, pictures })).toBe(true)
      expect(t.deliver).not.toHaveBeenCalled()
      expect(t.send).toHaveBeenCalledExactlyOnceWith(frame('refused', NOT_DELIVERED, 'cloud-1'))
    })
  })
})

/** A phone's message with pictures (#6162): paths the gateway checked, carried to the writer, which pastes them. None is typed here. */
describe('a message\'s pictures', () => {
  afterEach(() => vi.restoreAllMocks())
  const messageId = 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a47'
  const files = ['/kept/picture-a.png', '/kept/picture-b.jpg']
  const NOT_DELIVERED = 'The message could not be delivered to the agent.'
  const guests = (id: string): RegisteredSession | undefined => id === 'gx'
    ? { agentId: 'gx', sessionId: 'gx-s', engine: 'codex', guest: 'guest@example.com' } as RegisteredSession : agents.get(id)
  const sent = (payload: Record<string, unknown>) => {
    const run = deps({ resolve: guests, byAgent: guests }), inputs = createInput(run.deps)
    const submit = vi.spyOn(inputs.input, 'submit').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    inputs.messageRequest(payload)
    return { submit, told: () => vi.mocked(run.deps.clients.send).mock.calls.map(([frame]) => frame.payload) }
  }

  it.each([['a1', 'claude'], ['cx', 'codex']])('reaches %s (%s) as a mark a picture before the words, its paths carried with it', (agentId) => {
    const { submit } = sent({ agentId, content: 'hi', pictures: files })
    expect(submit.mock.calls).toEqual([[agentId, '[Image #][Image #]hi', undefined, undefined, null, { files, words: 'hi' }]])
  })

  // An engine reads a command only at the start of its box: its words go first, then its pictures (#6162).
  it.each([['/review this'], ['$skill go']])('reaches the controller as a command\'s words, then a mark a picture: %s', (words) => {
    const { submit } = sent({ agentId: 'a1', content: words, pictures: files })
    expect(submit.mock.calls).toEqual([['a1', `${words}[Image #][Image #]`, undefined, undefined, null, { files, words }]])
  })

  it.each<[string, unknown]>([
    ['eleven', Array.from({ length: 11 }, (_, i) => `/kept/picture-${i}.png`)],
    ['a relative one', ['kept/picture-a.png']],
    ['a line break', ['/kept/picture-a.png\n/kept/picture-b.png']],
    ['a NUL', ['/kept/picture-a.png\0']],
    ['a tab', ['/kept/picture\ta.png']],
    ['an escape', ['/kept/picture-a.png\u001b[2J']],
    ['a DEL', ['/kept/picture-a.png\u007f']],
    ['one over 4096 bytes', [`/${'a'.repeat(4096)}`]],
    ['one not a string', [files[0], 7]],
    ['no list', files[0]],
    ['an empty list', []],
    ['nothing', null],
  ])('refuses the whole message with pictures that are not up to ten absolute paths of a line: %s', (_what, pictures) => {
    for (const content of ['hi', '']) {
      const { submit, told } = sent({ agentId: 'a1', content, pictures, messageId })
      expect(submit).not.toHaveBeenCalled()
      // Not the engine's doing: told as a message that could not be delivered, by its id and to every window.
      expect(told()).toEqual([{ messageId, state: 'refused', message: NOT_DELIVERED }, { message: NOT_DELIVERED }])
    }
  })

  // A phone's message of pictures alone: the gateway forwards empty words with them.
  it('of pictures alone is a whole message, its marks alone; empty words without pictures are none, as today', () => {
    const { submit } = sent({ agentId: 'a1', content: '', pictures: files })
    expect(submit.mock.calls).toEqual([['a1', '[Image #][Image #]', undefined, undefined, null, { files, words: '' }]])
    const none = sent({ agentId: 'a1', content: '', messageId })
    expect(none.submit).not.toHaveBeenCalled()
    expect(none.told()).toEqual([{ messageId, state: 'refused', message: 'The message could not be delivered to the agent.' }])
  })

  it('a message with no pictures at all goes as today', () => {
    const { submit, told } = sent({ agentId: 'a1', content: 'hi', messageId })
    expect(submit.mock.calls).toEqual([['a1', 'hi', undefined, expect.any(Function), null]])
    expect(told()).toEqual([])
  })

  it.each([
    ['a guest\'s agent', 'gx', 'The message could not be delivered to the agent.'],
    ['an engine that takes none', 'cc', 'Not sent: Command Code didn\'t take the picture.'],
  ])('refuses the whole message to %s, and types none of it', (_to, agentId, words) => {
    const { submit, told } = sent({ agentId, content: 'hi', pictures: files, messageId })
    expect(submit).not.toHaveBeenCalled()
    // Told as every refusal is: the app that sent it by its id, and every window.
    expect(told()).toEqual([{ messageId, state: 'refused', message: words }, { message: words }])
  })

  // Named by why alone: a path or a word of the message in the log would be the person's content.
  it('a picture refusal is logged by its reason, with no path or words', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const [agentId, pictures] of [['a1', ['kept/picture-a.png']], ['gx', files], ['cc', files]] as const) {
      sent({ agentId, content: 'secret words', pictures, messageId })
    }
    const lines = warn.mock.calls.map((call) => call.join(' '))
    expect(lines.map((line) => line.replace(/^.*pictures refused · /, ''))).toEqual(['paths', 'guest', 'engine'])
    expect(lines.filter((line) => line.includes('kept') || line.includes('secret'))).toEqual([])
  })

  it('a guest\'s message without pictures goes as today', () => {
    const { submit, told } = sent({ agentId: 'gx', content: 'hi', messageId })
    expect(submit.mock.calls).toEqual([['gx', 'hi', undefined, expect.any(Function), null]])
    expect(told()).toEqual([])
  })
})

/** The box of a Claude Code pane a message's pictures go into (#6162): its marks as the engine numbers them, its words, a path it shows
 *  as text. */
interface PictureBox { marks: number[]; next: number; words: boolean; text: string }

/**
 * A Claude Code pane that takes a message's [files] and [words] (#6162): each quoted path pasted alone draws the box's next mark,
 * from 3 on, or does what [paste] says; Ctrl+U empties the box. [before]: told each paste or key first, its answer the terminal's
 * in their place. [steps]: what went in.
 */
function picturePane(files: string[], words: string, { paste, before }: { paste?: (box: PictureBox, quoted: string) => void,
  before?: (typed: string) => TerminalActionResult | void } = {}) {
  const steps: string[] = []
  const box: PictureBox = { marks: [], next: 3, words: false, text: '' }
  const held = () => {
    const marks = box.marks.map((n) => `[Image #${n}]`).join(''), typed = box.words ? words : ''
    return (/^[/$]/.test(words) ? typed + marks : marks + typed) + box.text
  }
  const run = deps()
  let failing = false
  const left = new LeftInBox({ ...run.deps, mark: () => {} })
  run.deps.readScreen = async () => ({ messageHold: null, pane: { draft: !!held(), idle: true } }) as unknown as ScreenReading
  run.deps.submission = { ...inlineSubmission, policy: () => ({ pictures: { quote: (path: string) => `'${path}'` } }) as unknown as SubmissionPolicy,
    read: async (_session, _capture, prompt) => {
      if (failing) throw new Error('worker gone')
      const rest = held().replace(/\[Image #\d+\]/g, '')
      const read: SubmissionReading['box'] = !held() ? 'empty' : held() === prompt ? 'own' : prompt.includes(held()) ? 'maybe' : 'other'
      return { draft: false, composer: true, nativeDraft: 'clear', box: read,
        pictures: { marks: [...box.marks], rest: rest && createHash('sha256').update(rest).digest('hex').slice(0, 16) } }
    } }
  run.deps.terminal.submitTerminalAction = vi.fn(async (_id: string, text: string, options?: SubmitOptions) => {
    const answer = before?.(text)
    if (answer) return answer
    if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
    steps.push(`paste ${text}`)
    if (!text.startsWith('\'')) box.words = true
    else if (paste) paste(box, text)
    else box.marks.push(box.next++)
    const withheld = await options?.beforeEnter?.() ?? null
    if (withheld) return terminalEnterWithheld(withheld)
    steps.push('Enter')
    return ok
  })
  run.deps.terminal.keyTerminalAction = vi.fn(async (_id: string, key: string, allowed?: () => boolean) => {
    const answer = before?.(key)
    if (answer) return answer
    if (allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
    steps.push(key)
    if (key === 'C-u') Object.assign(box, { marks: [], words: false, text: '' })
    return ok
  })
  const write = messageWriter(run.deps, left)
  const send = async (alone?: string) => {
    const written = write('a1', alone ?? withPictures(files.length, words), undefined, undefined, { goes: () => true, at: () => {}, ...(alone ? {} : { pictures: { files, words } }) })
    await vi.advanceTimersByTimeAsync(60_000)
    return await written
  }
  const fail = (what: 'capture' | 'read' | null) => { run.setPane(what === 'capture' ? null : READY_PANE); failing = what === 'read' }
  return { steps, left, send, fail }
}

/** A message's pictures in its writer, under the pane's lock (#6162). */
describe('a message\'s pictures in its writer', () => {
  beforeEach(() => { vi.useFakeTimers(); for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const files = ['/kept/picture-a.png', '/kept/picture-b.jpg']
  const pasted = files.map((file) => `paste '${file}'`)

  // Its pictures go in through the writer's own guards: its one call, its keys, its looks, a Stop and whoever asked (lib/messagePictures.ts).
  it('hands a message\'s pictures to their writer with its own call, keys, looks and guards', async () => {
    const p = picturePane(files, 'hi')
    expect(await p.send()).toEqual(ok)
    const [pictures, writer] = vi.mocked(writePictured).mock.calls.at(-1)!
    expect(pictures).toEqual({ files, words: 'hi' })
    expect([writer.text, writer.typed, writer.quote('/a b.png')]).toEqual(['[Image #][Image #]hi', 'hi', '\'/a b.png\''])
    expect(await writer.look('')).toEqual({ hold: null, reading: expect.objectContaining({ pictures: { marks: [3, 4], rest: expect.any(String) } }) })
    // A pane not captured, or a reader that fails, is a look that read nothing.
    p.fail('capture')
    expect(await writer.look('')).toEqual({ hold: null, reading: null })
    p.fail('read')
    expect(await writer.look('')).toEqual({ hold: null, reading: null })
    p.fail(null)
    expect(await writer.key('C-u', () => true)).toEqual(ok)
    expect(p.steps.slice(-1)).toEqual(['C-u'])
    expect(writer.goes()).toBe(true)
    p.left.stop('a1')
    expect(writer.goes()).toBe(false)
    expect(await writer.settled('[Image #3][Image #4]hi')).toBe('stopped')
    expect(await writer.submit('more', async () => null, writer.goes)).toEqual(terminalActionNotStarted('terminal control revoked'))
  })

  // Typed in more than one write, it lost the pane between them as a restart named its new engine: a picture stayed in the box (#6398).
  it('begins none while its agent\'s row waits for the name of its engine, and a message without them does', async () => {
    const p = picturePane(files, 'hi'), row = agents.get('a1')!, { processIdentity } = row
    Object.assign(row, { processIdentity: null, awaitsEngine: '1:1' })
    try {
      expect(await p.send()).toEqual({ state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED })
      expect(p.steps).toEqual([])
      expect(await picturePane(files, 'hi').send('hi')).toEqual(ok)
      Object.assign(row, { processIdentity: { pid: 7, executable: 'claude', startMarker: 'b' } })
      const before = p.steps.length
      expect(await p.send()).toEqual(ok)
      expect(p.steps.length).toBeGreaterThan(before)
    } finally {
      delete row.awaitsEngine
      row.processIdentity = processIdentity
    }
  })

  // The lib may lend a call an `allowed` that forgets a Stop: core's own guard is asked with it on every paste and key.
  it('the writer\'s own Stop guard holds on the pictures it lends out, whatever the lib passes', async () => {
    const p = picturePane(files, 'hi')
    expect(await p.send()).toEqual(ok)
    const [, writer] = vi.mocked(writePictured).mock.calls.at(-1)!
    const steps = p.steps.length
    p.left.stop('a1')
    expect(await writer.submit('more', async () => null, () => true)).toEqual(terminalActionNotStarted('terminal control revoked'))
    expect(await writer.key('C-u', () => true)).toEqual(terminalActionNotStarted('terminal control revoked'))
    expect(p.steps.length).toBe(steps)
  })

  // Nothing of the message reached the box: nothing is left in it to tell.
  it('a picture refusal with nothing pasted leaves nothing behind', async () => {
    const p = picturePane(files, 'hi', { before: (typed) => typed.startsWith('\'') ? terminalActionNotStarted('terminal lease refused') : undefined })
    expect(await p.send()).toEqual(terminalActionNotStarted('terminal lease refused'))
    expect(p.steps).toEqual([])
    expect(p.left.has('a1')).toBe(false)
  })

  // Its pictures in the box, words or an Enter that do not go are no message never typed: its marks wait there, told (#6162).
  it('a Stop between the pictures and the words leaves them the left-in-box way', async () => {
    let stop = () => {}
    const p = picturePane(files, 'hi', { before: (typed) => { if (typed === 'hi') stop() } })
    stop = () => p.left.stop('a1')
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_terminal control revoked'))
    expect(p.steps).toEqual(pasted)
    expect(p.left.has('a1')).toBe(true)
  })

  // An Enter in the terminal sends what the box holds: the pictures alone, or a command's words with the marks put so far.
  it('pictures left in the box are recorded as the marks alone, not the whole message', async () => {
    let stop = () => {}
    const p = picturePane(files, 'hi', { before: (typed) => { if (typed === 'hi') stop() } })
    stop = () => p.left.stop('a1')
    const typed = vi.spyOn(p.left, 'typed')
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_terminal control revoked'))
    expect(typed.mock.calls.map(([, text, as]) => [text, as?.partial])).toEqual([['[Image #][Image #]', true]])
  })

  it('a command\'s words left in the box are recorded as its words and the marks put so far', async () => {
    const refused = terminalActionNotStarted('terminal lease refused')
    const p = picturePane(files, '/review hi', { before: (typed) => typed === `'${files[1]}'` ? refused : undefined })
    const typed = vi.spyOn(p.left, 'typed')
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_not_taken'))
    expect(p.steps).toEqual(['paste /review hi', pasted[0]])
    expect(typed.mock.calls.map(([, text, as]) => [text, as?.partial])).toEqual([['/review hi[Image #]', true]])
  })

  it('pictures alone whose Enter is refused are left the left-in-box way', async () => {
    const p = picturePane(files, '', { before: (key) => key === 'Enter' ? terminalActionRejected('enter refused') : undefined })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_enter refused'))
    expect(p.steps).toEqual(pasted)
    expect(p.left.has('a1')).toBe(true)
  })

  // What one Ctrl+U leaves of a path Claude Code wrapped over two rows reads `maybe` against it: its own text, taken out.
  it('a maybe box read against the quoted path is literal', async () => {
    let shown = 0
    const p = picturePane(files, 'hi', { paste: (box, quoted) => { if (shown++) box.marks.push(box.next++); else box.text = quoted.slice(0, 9) } })
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([pasted[0], 'C-u', ...pasted, 'paste hi', 'Enter'])
  })
})

/** #6067: a Terminal has no engine to take a message, so no turn and no retry follow its one Enter. */
describe('a person\'s message to a plain Terminal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(paneServers, 'of').mockReturnValue('41:9')
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const uuid = (n: number) => `b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a4${n}`
  const NOT_DELIVERED = 'The message could not be delivered to the agent.'
  const NOT_CONFIRMED = 'The message delivery could not be confirmed. Check the agent before trying again.'
  const ENDED = 'Not sent: this terminal has ended. Open a new one.'
  const NOT_RUNNING = 'This agent process is no longer running.'
  const ASKING = 'Terminal is asking for permission. Answer it first, in the app or in its terminal, then send the message again.'
  const outcome = (state: string, message?: string, n = 1) => ({ type: 'message_outcome', agentId: 'sh', dbSessionId: 'sh', payload: { messageId: uuid(n), state, ...(message ? { message } : {}) } })
  const error = (message: string) => ({ type: 'error', agentId: 'sh', dbSessionId: 'sh', payload: { message } })
  const pane1: TerminalRuntimeRef = { backend: 'tmux', paneId: '%1' }, pane2: TerminalRuntimeRef = { backend: 'tmux', paneId: '%2' }
  const at = (runtime: TerminalRuntimeRef) => ({ runtimes: [runtime], primaryRuntimeKey: terminalRouteKey(runtime) })

  /** The core's own control and coordinator over a tmux of one pane with no engine in it: every write to it is written down. */
  function terminal(over: Partial<InputDeps> = {}) {
    const t = {
      row: { agentId: 'sh', sessionId: '', active: true, engine: 'terminal', ...at(pane1) } as RegisteredSession | undefined,
      pane: { dead: false, exitStatus: null, command: 'zsh', engineExit: null } as TerminalPaneRead,
      screen: '$ ls\nREADME.md\n$ ' as string | null,
      refused: false,
      writes: [] as string[],
      /** While the text goes in, between it and its Enter, and while that goes in. */
      inPaste: async () => {},
      pasted: async () => {},
      entered: async () => {},
      pasting: null as TerminalActionResult | Error | null,
      enter: ok,
    }
    const backend = {
      name: 'tmux', instanceId: 'tmux:default',
      validate: async () => ({ state: 'gone', reason: 'no engine in it' }),
      paneState: vi.fn(async () => t.pane),
      capture: async () => t.screen === null ? { state: 'failed', reason: 'timed out' } : { state: 'succeeded', value: t.screen },
      submitText: async (runtime: TerminalRuntimeRef, text: string, options?: SubmitOptions) => {
        if (t.pasting instanceof Error) throw t.pasting
        if (t.pasting) return t.pasting
        if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
        options?.at?.('pasting')
        t.writes.push(`${runtime.paneId} ${text}`)
        await t.inPaste()
        options?.at?.('pasted')
        await t.pasted()
        const held = await options?.beforeEnter?.()
        if (held) return terminalEnterWithheld(held)
        if (options?.allowed?.() === false) return terminalEnterWithheld('terminal control revoked')
        options?.at?.('entering')
        t.writes.push(`${runtime.paneId} Enter`)
        await t.entered()
        return t.enter
      },
      typeLiteral: async () => { t.writes.push('literal'); return ok },
      sendKey: async (_runtime: TerminalRuntimeRef, key: string) => { t.writes.push(`key ${key}`); return ok },
    } as unknown as TerminalBackend
    const resolve = (id: string) => id === 'sh' ? t.row : undefined
    const control = createTerminalControl({ resolve, terminals: new TerminalBackendCoordinator([backend], ['tmux']), refused: () => t.refused })
    const run = deps({ resolve, byAgent: resolve, agentIdFor: (id) => id, terminal: control, ...over })
    const inputs = createInput(run.deps), usage = vi.fn()
    return Object.assign(t, {
      run, inputs, control, backend, usage,
      send: (content: string, n = 1, seen: Record<string, unknown> = { engine: 'terminal' }) => inputs.messageRequest({ agentId: 'sh', content, messageId: uuid(n), ...seen }, usage),
      told: () => vi.mocked(run.deps.clients.send).mock.calls.map(([frame]) => frame),
    })
  }
  const gate = () => {
    let open!: () => void
    const shut = new Promise<void>((resolve) => { open = resolve })
    return { shut, open: () => open() }
  }
  const minute = () => vi.advanceTimersByTimeAsync(60_000)

  it('is typed with one Enter, told sent, and nothing is written or said after', async () => {
    const typed = vi.fn(), t = terminal({ typed })
    t.send('sh ask.sh')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.told()).toEqual([outcome('sent')])
    await minute()
    expect(t.writes).toEqual(['%1 sh ask.sh', '%1 Enter'])
    expect(t.told()).toEqual([outcome('sent')])
    expect(t.usage.mock.calls).toEqual([['taken']])
    expect(typed).toHaveBeenCalledExactlyOnceWith('sh')
    const logged = vi.mocked(console.log).mock.calls.join('\n')
    expect(logged).toContain('recv · engine=terminal · bytes=9')
    expect(logged).not.toContain('ask.sh')
  })

  it('one an app gave no id is typed the same way, and only what went wrong is said', async () => {
    const t = terminal()
    t.inputs.messageRequest({ agentId: 'sh', content: 'ls', engine: 'terminal' })
    await minute()
    expect(t.writes).toEqual(['%1 ls', '%1 Enter'])
    expect(t.told()).toEqual([])
    t.pane = 'gone'
    t.inputs.messageRequest({ agentId: 'sh', content: 'ls', engine: 'terminal' })
    await minute()
    expect(t.told()).toEqual([error(ENDED)])
  })

  // An agent's row turns into a Terminal's as its engine ends: words sent to it just then would run as a command (#6067).
  it('one meant for an engine that has ended is refused at once, though the pane is busy, and so is a copy', async () => {
    const CLAUDE_ENDED = 'Not sent: Claude Code has ended, and this is a terminal now. Sent again, your message runs as a command.'
    const t = terminal(), other = gate()
    const writing = t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
    t.send('clean the build', 1, { engine: 'claude' })
    expect(t.told()).toEqual([outcome('refused', CLAUDE_ENDED), error(CLAUDE_ENDED)])
    t.send('clean the build', 1, { engine: 'claude' })
    expect(t.told().slice(2)).toEqual([outcome('refused', CLAUDE_ENDED), error(CLAUDE_ENDED)])
    other.open()
    await writing
    await minute()
    expect(t.writes).toEqual([])
    expect(t.told()).toHaveLength(4)
    expect(t.usage.mock.calls).toEqual([['runtime_gone'], ['runtime_gone']])
  })

  it.each<[string, Record<string, unknown>]>([
    ['no engine', {}], ['one that is no name', { engine: ['terminal'] }], ['one nobody knows', { engine: 'no-such-engine' }],
  ])('one that names %s is refused as before a Terminal took any, its engine never said', async (_what, seen) => {
    const t = terminal()
    t.send('ls', 1, seen)
    await minute()
    expect(t.writes).toEqual([])
    expect(t.told()).toEqual([outcome('refused', NOT_RUNNING), error(NOT_RUNNING)])
    for (const level of ['log', 'warn', 'error'] as const) expect(JSON.stringify(vi.mocked(console[level]).mock.calls)).not.toContain('no-such-engine')
    t.inputs.input.forget('sh')
  })

  it('two close together are typed whole, in the order sent, behind a write already in the pane', async () => {
    const t = terminal(), other = gate(), first = gate()
    const writing = t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
    t.pasted = () => first.shut
    t.send('one', 1)
    t.send('two', 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.writes).toEqual([])
    other.open()
    await writing
    await vi.advanceTimersByTimeAsync(0)
    expect(t.writes).toEqual(['%1 one'])
    first.open()
    await minute()
    expect(t.writes).toEqual(['%1 one', '%1 Enter', '%1 two', '%1 Enter'])
    expect(t.told()).toEqual([outcome('sent', undefined, 1), outcome('sent', undefined, 2)])
  })

  it('a ninth waiting for the pane is refused at once, and one sent once they are typed is not', async () => {
    const t = terminal(), other = gate()
    const writing = t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
    for (let n = 1; n <= 8; n++) t.send(`${n}`, n)
    expect(t.told()).toEqual([])
    t.send('9', 9)
    const FULL = 'This agent already has too many queued messages. Try again after the current operation finishes.'
    expect(t.told()).toEqual([outcome('refused', FULL, 9), error(FULL)])
    other.open()
    await writing
    await minute()
    t.send('9', 9)
    await minute()
    expect(t.writes.filter((write) => write !== '%1 Enter')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `%1 ${n}`))
  })

  it('waits for the pane 8 s at most, then is refused, and is not typed once the pane is free', async () => {
    const t = terminal(), other = gate()
    const writing = t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
    t.send('rm -r build')
    await vi.advanceTimersByTimeAsync(7_999)
    expect(t.told()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.told()).toEqual([outcome('refused', NOT_DELIVERED), error(NOT_DELIVERED)])
    other.open()
    await writing
    await minute()
    expect(t.writes).toEqual([])
    expect(t.usage.mock.calls).toEqual([['paste_failed']])
  })

  it.each<[string, string, string, Partial<Pick<ReturnType<typeof terminal>, 'pasting' | 'enter'>>]>([
    ['its Enter may have been pressed', 'unknown', NOT_CONFIRMED, { enter: terminalActionPossiblyExecuted('no answer') }],
    ['its text may have been typed', 'unknown', NOT_CONFIRMED, { pasting: terminalActionPossiblyExecuted('no answer') }],
    ['its write threw', 'unknown', NOT_CONFIRMED, { pasting: new Error('cut off') }],
    ['its text was not typed', 'refused', NOT_DELIVERED, { pasting: terminalActionNotStarted('no tmux') }],
    ['its text was turned away', 'refused', NOT_DELIVERED, { pasting: terminalActionRejected('no such pane') }],
  ])('one where %s is %s: %s', async (_what, state, words, answers) => {
    const t = Object.assign(terminal(), answers)
    t.send('ls')
    await minute()
    expect(t.told()).toEqual([outcome(state, words), error(words)])
    expect(t.writes.filter((write) => write === '%1 Enter')).toHaveLength(answers.enter ? 1 : 0)
    // The pane takes the next one.
    Object.assign(t, { pasting: null, enter: ok })
    t.send('pwd', 2)
    await minute()
    expect(t.told().at(-1)).toEqual(outcome('sent', undefined, 2))
  })

  it('is not typed into a dialog on the screen, and says so', async () => {
    const t = terminal()
    t.screen = CLAUDE_PERMISSION
    t.send('ls')
    await minute()
    expect(t.writes).toEqual([])
    expect(t.told()).toEqual([outcome('refused', ASKING), error(ASKING)])
  })

  it('a dialog opened once it is typed keeps its Enter from being pressed, then or later', async () => {
    const t = terminal(), words = 'Not sent: Terminal asked for permission first. Answer it, then press Enter in its terminal to send your message, or clear it there.'
    t.pasted = async () => { t.screen = CLAUDE_PERMISSION }
    t.send('ls')
    await minute()
    expect(t.writes).toEqual(['%1 ls'])
    expect(t.told()).toEqual([outcome('in_prompt', words), error(words)])
  })

  // Nothing says a dialog is not open there, which its Enter would answer.
  it('is not typed on a screen that could not be read, nor its Enter pressed on one', async () => {
    const before = terminal(), UNREAD = 'Terminal\'s screen could not be read, so the message was not typed. Send it again in a moment.'
    before.screen = null
    before.send('ls')
    await minute()
    expect(before.writes).toEqual([])
    expect(before.told()).toEqual([outcome('refused', UNREAD), error(UNREAD)])
    const after = terminal(), words = 'Not sent: Terminal\'s screen could not be read. Press Enter in its terminal to send your message, or clear it there.'
    after.pasted = async () => { after.screen = null }
    after.send('ls')
    await minute()
    expect(after.writes).toEqual(['%1 ls'])
    expect(after.told()).toEqual([outcome('in_prompt', words), error(words)])
  })

  // From the core's start until its pane is found again, a row's pane id may be another's: a new tmux numbers from %0.
  it('is not typed while its row is dormant, though a pane of its id is there', async () => {
    const t = terminal()
    t.row!.active = false
    t.send('ls')
    await minute()
    expect(t.writes).toEqual([])
    expect(t.told()).toEqual([outcome('refused', NOT_DELIVERED), error(NOT_DELIVERED)])
  })

  it.each<[string, TerminalPaneRead, string]>([
    ['is gone', 'gone', ENDED],
    ['has ended in a pane kept open', { dead: true, exitStatus: 0, command: '', engineExit: null }, ENDED],
    ['could not be asked for', 'unknown', NOT_DELIVERED],
  ])('one whose shell %s is refused, nothing typed', async (_what, pane, words) => {
    const t = terminal()
    t.pane = pane
    t.send('ls')
    await minute()
    expect(t.writes).toEqual([])
    expect(t.told()).toEqual([outcome('refused', words), error(words)])
  })

  it('one whose Terminal was closed keeps its own words: refused with nothing typed, unknown once it was', async () => {
    const GONE = 'This harness is no longer available.'
    const waiting = terminal(), other = gate()
    const writing = waiting.inputs.deviceInput.legacyWrite('sh', () => other.shut)
    waiting.send('ls')
    waiting.row = undefined
    other.open()
    await writing
    await minute()
    expect(waiting.writes).toEqual([])
    expect(waiting.told()).toEqual([outcome('refused', GONE), error(GONE)])
    const typed = terminal()
    typed.pasted = async () => { typed.row = undefined }
    typed.send('ls')
    await minute()
    expect(typed.writes).toEqual(['%1 ls'])
    expect(typed.told()).toEqual([outcome('unknown', GONE), error(GONE)])
  })

  // The row says it is no longer the shell this was sent to: what its Enter would answer there is not known.
  it.each<[string, string, (t: ReturnType<typeof terminal>) => void]>([
    ['an engine started in it', 'unknown', (t) => { t.row!.engine = 'claude' }],
    ['its pane was replaced', 'unknown', (t) => { Object.assign(t.row!, at(pane2)) }],
    ['its move was left uncertain', 'unknown', (t) => { t.refused = true }],
    // Its screen is not read either while a caller has the pane: no engine is there for that caller's lease.
    ['a caller took its control', 'in_prompt', (t) => { t.control.pinTerminalControl('sh') }],
  ])('%s: not typed, and its Enter held back (%s) once it was', async (_what, state, change) => {
    const before = terminal()
    vi.mocked(before.backend.paneState).mockImplementation(async () => { change(before); return before.pane })
    before.send('ls')
    await minute()
    expect(before.writes).toEqual([])
    expect(before.told()[0]).toMatchObject({ payload: { state: 'refused' } })
    const after = terminal()
    after.pasted = async () => { after.screen = READY_PANE; change(after) }
    after.send('ls')
    await minute()
    expect(after.writes).toEqual(['%1 ls'])
    expect(after.told()[0]).toMatchObject({ payload: { state } })
  })

  it('a copy of one on its way or already sent is typed once', async () => {
    const t = terminal(), typing = gate()
    t.pasted = () => typing.shut
    t.send('ls')
    await vi.advanceTimersByTimeAsync(0)
    t.send('ls')
    typing.open()
    await minute()
    expect(t.told()).toEqual([outcome('sent')])
    t.send('ls')
    await minute()
    expect(t.writes).toEqual(['%1 ls', '%1 Enter'])
    expect(t.told()).toEqual([outcome('sent'), outcome('sent')])
    expect(t.usage.mock.calls).toEqual([['taken']])
  })

  it('waits while its Terminal changes host, then goes to the pane it ends on, or says why it did not', async () => {
    const moveGate = new MoveGate(), t = terminal({ moveGate })
    t.send('before')
    await minute()
    moveGate.hold('sh')
    t.send('ls', 2)
    await minute()
    expect(t.writes).toEqual(['%1 before', '%1 Enter'])
    Object.assign(t.row!, at(pane2))
    await moveGate.release('sh')
    expect(t.writes).toEqual(['%1 before', '%1 Enter', '%2 ls', '%2 Enter'])
    moveGate.hold('sh')
    t.send('ls', 3)
    await moveGate.refuseQueued('sh')
    const STOPPED = 'Not sent: this harness is not running.', HELD = 'This harness is held until the daemon restarts.'
    expect(t.told().slice(2)).toEqual([outcome('refused', STOPPED, 3), error(STOPPED)])
    moveGate.hold('sh')
    t.send('ls', 4)
    await moveGate.refuse('sh')
    expect(t.told().slice(4)).toEqual([outcome('refused', HELD, 4), error(HELD)])
    expect(t.usage.mock.calls).toEqual([['taken'], ['taken'], ['runtime_gone'], ['held']])
  })

  // #6058: whoever sent one that still waits hears what became of it, and nothing goes in after that.
  describe('as Harness stops', () => {
    const RESTARTED = 'Harness restarted before this message was sent. Send it again.'
    const refused = (n = 1) => [outcome('refused', RESTARTED, n), error(RESTARTED)]
    const now = () => vi.advanceTimersByTimeAsync(0)

    it('two waiting for the pane are refused in turn, and never typed', async () => {
      const t = terminal(), other = gate()
      const writing = t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
      t.send('one', 1)
      t.send('two', 2)
      await t.inputs.answerWaiting()
      expect(t.told()).toEqual([...refused(1), ...refused(2)])
      other.open()
      await writing
      await minute()
      expect(t.writes).toEqual([])
      expect(t.told()).toHaveLength(4)
      expect(t.usage.mock.calls).toEqual([['held'], ['held']])
    })

    it.each<[string, (moveGate: MoveGate) => Promise<void>]>([
      ['its Terminal let go', (moveGate) => moveGate.release('sh')], ['its Terminal refused', (moveGate) => moveGate.refuse('sh')],
    ])('one waiting while its Terminal changes host is refused, and nothing comes of it after, %s', async (_what, ends) => {
      const moveGate = new MoveGate(), t = terminal({ moveGate })
      moveGate.hold('sh')
      t.send('ls')
      await t.inputs.answerWaiting()
      expect(t.told()).toEqual(refused())
      await ends(moveGate)
      await minute()
      expect(t.writes).toEqual([])
      expect(t.told()).toHaveLength(2)
    })

    it('one an app gave no id hears the words alone', async () => {
      const t = terminal(), other = gate()
      void t.inputs.deviceInput.legacyWrite('sh', () => other.shut)
      t.inputs.messageRequest({ agentId: 'sh', content: 'ls', engine: 'terminal' })
      await t.inputs.answerWaiting()
      other.open()
      await minute()
      expect(t.writes).toEqual([])
      expect(t.told()).toEqual([error(RESTARTED)])
    })

    it('one being typed is waited for and told sent, the one behind it refused at once', async () => {
      const t = terminal(), typing = gate()
      t.pasted = () => typing.shut
      t.send('one', 1)
      await now()
      t.send('two', 2)
      const answered = t.inputs.answerWaiting()
      expect(t.told()).toEqual(refused(2))
      typing.open()
      await answered
      expect(t.told()).toEqual([...refused(2), outcome('sent', undefined, 1)])
      await minute()
      expect(t.writes).toEqual(['%1 one', '%1 Enter'])
      expect(t.told()).toHaveLength(3)
    })

    it.each<[string, 'inPaste' | 'pasted' | 'entered' | null, string[], string, string, string]>([
      ['not pasted yet', null, [], 'refused', RESTARTED, 'held'],
      ['being pasted', 'inPaste', ['%1 ls'], 'unknown', NOT_CONFIRMED, 'ambiguous'],
      ['typed, its Enter not yet', 'pasted', ['%1 ls'], 'in_prompt', messageStillWaitsText('terminal'), 'withheld'],
      ['its Enter going in', 'entered', ['%1 ls', '%1 Enter'], 'unknown', NOT_CONFIRMED, 'ambiguous'],
    ])('one still on its way after 1 s (%s) is answered by how far it got, once, and nothing more goes in', async (how, at, writes, state, words, counted) => {
      const t = terminal(), slow = gate()
      if (at) t[at] = () => slow.shut
      else vi.mocked(t.backend.paneState).mockImplementation(async () => { await slow.shut; return t.pane })
      t.send('ls')
      await now()
      const answered = t.inputs.answerWaiting()
      await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS)
      await answered
      expect(t.told(), how).toEqual([outcome(state, words), error(words)])
      slow.open()
      await minute()
      expect(t.writes).toEqual(writes)
      expect(t.told()).toHaveLength(2)
      expect(t.usage.mock.calls).toEqual([[counted]])
    })

    it('one that comes after is refused, and a copy of one already sent is told so', async () => {
      const t = terminal()
      t.send('ls', 1)
      await now()
      await t.inputs.answerWaiting()
      t.send('ls', 1)
      t.send('pwd', 2)
      await minute()
      expect(t.told()).toEqual([outcome('sent'), outcome('sent'), ...refused(2)])
      expect(t.writes).toEqual(['%1 ls', '%1 Enter'])
    })

    it('the agents\' messages are answered by the same step, and none waiting takes no time', async () => {
      const t = terminal(), agents = vi.spyOn(t.inputs.input, 'answerWaiting'), timers = vi.spyOn(globalThis, 'setTimeout')
      await t.inputs.answerWaiting()
      expect(agents).toHaveBeenCalledOnce()
      expect(timers).not.toHaveBeenCalled()
    })
  })

  // Only the person's own message goes this way: everything else that writes to an agent finds no engine to write to.
  it.each<[string, (t: ReturnType<typeof terminal>) => unknown, (t: ReturnType<typeof terminal>) => void]>([
    ['a teammate\'s message', (t) => t.inputs.submitAgent('sh', 'ls', 'team:1'),
      (t) => expect(t.run.deps.deliveries.settled).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'team:1', state: 'rejected' }))],
    ['a delivery', (t) => t.inputs.submitAgent('sh', 'ls', 'orchestrator-1'),
      (t) => expect(t.run.deps.deliveries.settled).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'orchestrator-1', state: 'rejected' }))],
    ['a delivery with an empty id', (t) => t.inputs.submitAgent('sh', 'ls', ''), (t) => expect(t.told()).toEqual([error(NOT_RUNNING)])],
    ['a delivery with no id', (t) => t.inputs.submitAgent('sh', 'ls'), (t) => expect(t.told()).toEqual([error(NOT_RUNNING)])],
    ['the Device\'s', (t) => t.inputs.deviceInput.submit('sh', 'ls', 'device-1'),
      (t) => expect(t.run.device.delivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'device-1', state: 'rejected' }))],
    ['a first task', (t) => t.inputs.input.submitFirstTask('sh', 'ls'), (t) => expect(t.told()).toEqual([error(NOT_RUNNING)])],
    ['a Stop\'s key', (t) => t.inputs.input.cancelConfirmed('sh'), () => {}],
    ['a client\'s keys', (t) => {
      const answer = vi.fn((result: Record<string, unknown>) => { expect(result).toMatchObject({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 0 }) })
      createKeyRequest({ resolve: () => t.row, held: () => false, moveGate: new MoveGate(), key: (id, key) => t.control.keyTerminalAction(id, key),
        alone: (id, until, write) => t.inputs.deviceInput.exclusiveWrite(id, until, write), typed: () => {} })({ agentId: 'sh', keys: ['Enter'] }, answer)
      return vi.waitFor(() => expect(answer).toHaveBeenCalledOnce())
    }, () => {}],
  ])('%s is refused there as before, nothing written', async (_what, write, told) => {
    const t = terminal()
    const writing = write(t)
    await minute()
    await writing
    told(t)
    expect(t.writes).toEqual([])
    t.inputs.input.forget('sh')
    t.inputs.deviceInput.forget('sh')
  })
})

describe('every route a message takes to a pane', () => {
  afterEach(() => vi.restoreAllMocks())

  /** Each way a message reaches an agent's pane, and what it is told when the pane holds it back. */
  const asking = 'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.'
  const refused = (deliveryId: string, reason: string) => expect.objectContaining({ deliveryId, state: 'rejected', reason })
  const routes: Array<[string, string, (inputs: ReturnType<typeof createInput>) => void, (run: ReturnType<typeof deps>) => void]> = [
    ['the app', 'a1', (inputs) => inputs.messageRequest({ agentId: 'a1', content: 'from the app' }),
      (run) => expect(run.deps.clients.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', agentId: 'a1', payload: { message: asking } }))],
    ['the phone, through the relay\'s message frame', 'a1', (inputs) => inputs.messageRequest({ sessionId: 's1', content: 'from the phone', tabId: 'tab-1' }),
      (run) => expect(run.deps.clients.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', agentId: 'a1', payload: { message: asking } }))],
    ['the orchestrator', 'a1', (inputs) => inputs.submitAgent('a1', 'from the orchestrator', 'orchestrator-1'),
      (run) => expect(run.deps.deliveries.settled).toHaveBeenCalledWith(refused('orchestrator-1', 'permission_open'))],
    ['Agent Messages', 'a1', (inputs) => inputs.submitAgent('a1', 'from a teammate', 'team:1'),
      (run) => expect(run.deps.deliveries.settled).toHaveBeenCalledWith(refused('team:1', 'team_waiting_user'))],
    ['the Device, to Claude Code', 'a1', (inputs) => inputs.deviceInput.submit('a1', 'from the device', 'device-1'),
      (run) => expect(run.device.inputStatus).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'device-1', phase: 'waiting_for_user' }))],
    ['the Device, to an engine it queues for', 'cc', (inputs) => inputs.deviceInput.submit('cc', 'from the device', 'device-2'),
      (run) => expect(run.device.delivery).toHaveBeenCalledWith(refused('device-2', 'permission_open'))],
  ]

  it.each(routes)('%s: types nothing into a permission prompt, and says why', async (_route, agent, send, told) => {
    const run = deps()
    run.setPane(agent === 'cc' ? COMMANDCODE_PERMISSION : CLAUDE_PERMISSION)
    const inputs = createInput(run.deps)
    send(inputs)
    await vi.waitFor(() => told(run))
    expect(run.deps.terminal.submitTerminalAction).not.toHaveBeenCalled()
    inputs.deviceInput.forget(agent)
    inputs.input.forget(agent)
  })

  it.each(routes)('%s: reaches the pane when it is ready', async (_route, agent, send) => {
    const run = deps()
    const inputs = createInput(run.deps)
    send(inputs)
    await vi.waitFor(() => expect(run.deps.terminal.submitTerminalAction).toHaveBeenCalledTimes(1))
    inputs.deviceInput.forget(agent)
    inputs.input.forget(agent)
  })

  it('has one writer: nothing in the daemon submits text to a pane but it', () => {
    // A route added later that called the terminal directly would type into a permission prompt.
    const root = new URL('../', import.meta.url).pathname
    const using = sourceFiles(root)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts') && readFileSync(join(root, file), 'utf8').includes('submitTerminalAction'))
    expect(using.sort()).toEqual(['core/input.ts', 'core/terminals/control.ts'])
    expect(readFileSync(join(root, 'core/input.ts'), 'utf8').match(/submitTerminalAction\(/g)).toHaveLength(1)
    expect(messageWriter).toBeTypeOf('function')
  })

  it('asks an engine for the key after an Enter in one place, in the message\'s own write', () => {
    // Asked anywhere else (a timer, a poll of the pane, a turn event, a look in another message's write), a key could go to a
    // row that is not the message's just typed.
    const root = new URL('../', import.meta.url).pathname
    const asking = sourceFiles(root).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .flatMap((file) => (readFileSync(join(root, file), 'utf8').match(/\.nextKey\(/g) ?? []).map(() => file))
    expect(asking).toEqual(['core/input.ts'])
  })
})

const ASKS: SubmissionPolicy = { typesWhileBusy: true, verifyMs: 1_000, busyInput: { mode: 'native_input' }, keyAfterEnter: true }

/**
 * An engine whose code names the key after a message's Enter, and the writer that asks it, over core's own fences and its own
 * record of words left in a box. [shown] is what its pane shows at each look after the Enter, the last again from there, as
 * words: `row`, the engine's row of our message, for which it names Alt+M; `unread`, a pane with no reading; a hold by its own
 * name; null, no capture. For anything else it names none. It names its key whatever is open over it.
 */
function afterEnter(shown: Array<string | null>, { idle = false, policy = ASKS, session = {}, submitted = ok }: {
  idle?: boolean; policy?: SubmissionPolicy; session?: object; submitted?: TerminalActionResult
} = {}) {
  const t = {
    session: { agentId: 'h1', engine: 'one', sessionId: 's1', boundAt: 1, active: true, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [], ...session } as unknown as RegisteredSession | undefined,
    /** What was typed, and each key by when it was pressed after the message's Enter. */
    typed: [] as string[], keys: [] as string[],
    /** Each capture after the Enter, which of them were read for a dialog and handed to the engine, and the words with them. */
    looks: [] as Array<string | null>, read: [] as Array<string | null>, asked: [] as string[], askedOf: [] as string[],
    /** What happens as a look is captured, as it is read, as the engine is asked, and while a key waits for the pane's lease. */
    onLook: undefined as (() => unknown) | undefined, onRead: undefined as (() => void) | undefined,
    onAsk: undefined as (() => void) | undefined, leased: undefined as (() => unknown) | undefined,
    keyResult: ok,
  }
  let enteredAt: number | null = null
  const since = () => Date.now() - enteredAt!
  const resolve = () => t.session
  const submission = createSubmissions({ policy: () => policy, stop: () => undefined, seesTurns: () => false, handles: () => false, transport: { read: vi.fn(), echo: vi.fn() }, resolve,
    inline: () => ({ policy, echo: vi.fn(),
      read: () => ({ draft: false, composer: true, nativeDraft: 'clear', box: 'empty' }),
      nextKey: (capture, text) => {
        t.asked.push(capture); t.askedOf.push(text); t.onAsk?.()
        return capture.includes('row') ? 'alt-m' : null
      } }) })
  const terminal = {
    validateTerminal: async () => true,
    // The look for words an earlier daemon left: none here, and not one of the looks these tests count.
    captureSized: async () => null,
    captureTerminal: vi.fn(async () => {
      if (enteredAt === null) return 'before'
      const look = shown[Math.min(t.looks.length, shown.length - 1)]!
      // No two looks are one string, so that what was read and what was asked are told apart.
      const capture = look && `${look} #${t.looks.length + 1}`
      t.looks.push(capture); await t.onLook?.()
      return capture
    }),
    submitTerminalAction: vi.fn(async (_id: string, text: string, options?: SubmitOptions): Promise<TerminalActionResult> => {
      t.typed.push(text)
      const why = await options?.beforeEnter?.()
      if (why) return terminalEnterWithheld(why)
      t.typed.push('Enter'); enteredAt = Date.now()
      return submitted
    }),
    keyTerminalAction: vi.fn(async (_id: string, key: string, allowed?: () => boolean): Promise<TerminalActionResult> => {
      // The pane's lease is waited for, then [allowed] is asked, as terminals/control.ts does.
      await Promise.resolve(); await t.leased?.()
      if (allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
      if (t.keyResult.dispatch !== 'not_started') t.keys.push(`${key} at ${since()}`)
      return t.keyResult
    }),
  }
  const screens = createScreens({ handles: () => false, transport: { read: vi.fn() }, resolve, inline: (_engine, capture) => capture?.includes('unread')
    ? undefined : { pane: { idle }, messageHold: capture?.match(/\w+_(?:open|hidden)/)?.[0] ?? null, teamHold: null } as never })
  const readScreen: InputDeps['readScreen'] = async (session, capture) => {
    if (enteredAt !== null) { t.read.push(capture); t.onRead?.() }
    return screens.read(session, capture)
  }
  const run = { submission, resolve, readScreen, terminal: terminal as unknown as InputDeps['terminal'] }
  const left = new LeftInBox({ ...run, mark: () => {} })
  const write = messageWriter(run, left)
  /** Sends one message and gives a minute for anything that would still come after it: its answer, and when that came. */
  const send = async (message = 'the ask') => {
    let ended = 0
    const written = write('h1', message).then((result) => { ended = enteredAt === null ? 0 : since(); return result })
    await vi.advanceTimersByTimeAsync(60_000)
    return { result: await written, ended }
  }
  return { t, left, run, write, send }
}

describe('the key an engine names after a message\'s Enter', () => {
  const said = (to: 'log' | 'warn') => vi.mocked(console[to]).mock.calls.map(([line]) => String(line)).filter((line) => line.includes('next key'))
  beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it.each<[string, { shown: string[]; idle?: boolean }, { keys: string[]; looks: number; ended: number }]>([
    ['presses it at once on the row, and looks no more', { shown: ['row'] }, { keys: ['M-m at 0'], looks: 1, ended: 0 }],
    ['looks again for a row drawn late', { shown: ['empty', 'empty', 'row'] }, { keys: ['M-m at 200'], looks: 3, ended: 200 }],
    ['looks for 0.3 s when no row comes, and presses nothing', { shown: ['empty'] }, { keys: [], looks: 4, ended: 300 }],
    ['presses nothing once the turn ended and took the message, no row left', { shown: ['ours', 'empty'] }, { keys: [], looks: 4, ended: 300 }],
    ['presses it once when the turn ends after the row was read', { shown: ['row', 'empty'] }, { keys: ['M-m at 0'], looks: 1, ended: 0 }],
    ['presses nothing over what the person types', { shown: ['ours', 'theirs'] }, { keys: [], looks: 4, ended: 300 }],
    ['looks once at an agent idle before the message', { idle: true, shown: ['empty'] }, { keys: [], looks: 1, ended: 0 }],
    ['takes a pane not read as no answer from an idle agent', { idle: true, shown: ['unread', 'empty'] }, { keys: [], looks: 2, ended: 100 }],
  ])('%s', async (_what, { shown, idle }, { keys, looks, ended }) => {
    const a = afterEnter(shown, { idle })
    expect(await a.send()).toEqual({ result: ok, ended })
    expect(a.t.typed).toEqual(['the ask', 'Enter'])
    expect(a.t.keys).toEqual(keys)
    expect(a.t.looks).toHaveLength(looks)
    expect(a.left.has('h1')).toBe(false)
    // One line a message: which key, how many looks and how long, and nothing of the message or the screen.
    expect(said('log')).toEqual([`[inject] h1 next key · ${keys.length ? 'alt-m' : 'none'} · looks=${looks} · ${ended} ms`])
    expect(said('warn')).toEqual([])
  })

  it('reads what is open and asks the engine from one capture, at every look', async () => {
    const a = afterEnter(['empty', 'empty', 'empty', 'row'])
    await a.send()
    expect(a.t.keys).toEqual(['M-m at 300'])
    expect(a.t.looks).toEqual(['empty #1', 'empty #2', 'empty #3', 'row #4'])
    expect(a.t.read).toEqual(a.t.looks)
    expect(a.t.asked).toEqual(a.t.looks)
  })

  // Opened between the row and the key, the row still on screen above it: the engine, which would name its key, is not asked.
  // A list of suggestions is one: the person's words opened it, which the key would send.
  it.each(['question_open', 'permission_open', 'menu_open', 'popup_open', 'prompt_hidden', 'unread'])('presses nothing into a pane with %s, and presses once it is gone', async (hold) => {
    const held = afterEnter([`row ${hold}`])
    expect(await held.send()).toEqual({ result: ok, ended: 300 })
    expect(held.t).toMatchObject({ keys: [], asked: [] })
    expect(held.t.looks).toHaveLength(4)
    const closed = afterEnter([`row ${hold}`, `row ${hold}`, 'row'])
    expect(await closed.send()).toEqual({ result: ok, ended: 200 })
    expect(closed.t).toMatchObject({ keys: ['M-m at 200'], asked: ['row #3'] })
  })

  it('presses nothing behind a Stop: before a look, as the engine answers, or while the key waits for its lease', async () => {
    const before = afterEnter(['empty', 'row'])
    before.t.onLook = () => { setTimeout(() => before.left.stop('h1'), 50) }
    expect(await before.send()).toEqual({ result: ok, ended: 100 })
    expect(before.t).toMatchObject({ keys: [], looks: ['empty #1'] })
    expect(before.left.has('h1')).toBe(false)
    for (const at of ['onAsk', 'leased'] as const) {
      const a = afterEnter(['row'])
      a.t[at] = () => a.left.stop('h1')
      expect(await a.send(), at).toEqual({ result: ok, ended: 0 })
      expect(a.t, at).toMatchObject({ keys: [], looks: ['row #1'] })
    }
  })

  it('presses nothing for an agent gone or under another process, its row changed in place, or a lease refused', async () => {
    const gone = afterEnter([null])
    gone.t.onLook = () => { gone.t.session = undefined }
    expect(await gone.send()).toEqual({ result: ok, ended: 300 })
    expect(gone.t).toMatchObject({ keys: [], read: [], asked: [] })

    const another = afterEnter(['row'])
    another.t.onLook = () => { another.t.session!.processIdentity = { pid: 2, startMarker: 'two' } as ProcessIdentity }
    expect(await another.send()).toEqual({ result: ok, ended: 300 })
    expect(another.t).toMatchObject({ keys: [], asked: [] })

    // Under another as the engine answers: what it said of the screen before is not an answer any more.
    const meanwhile = afterEnter(['row'])
    meanwhile.t.onAsk = () => { meanwhile.t.session!.processIdentity = { pid: 2, startMarker: 'two' } as ProcessIdentity }
    expect(await meanwhile.send()).toEqual({ result: ok, ended: 300 })
    expect(meanwhile.t).toMatchObject({ keys: [], asked: ['row #1'] })

    const refused = afterEnter(['row'])
    refused.t.keyResult = terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    expect(await refused.send()).toEqual({ result: ok, ended: 0 })
    expect(refused.t).toMatchObject({ keys: [], looks: ['row #1'] })
    expect(refused.left.has('h1')).toBe(false)
    expect(said('log').at(-1)).toBe('[inject] h1 next key · none · looks=1 · 0 ms')
  })

  // The check of the lease asks a probe that fails again for seconds (lib/terminalBackendCoordinator.ts), as a capture can be
  // read late: meanwhile the person may have queued a message or begun a draft, which the key would send.
  it.each(['onLook', 'leased'] as const)('presses nothing for a screen a second old by then, and presses it for one a moment old (%s)', async (slow) => {
    const after = async (ms: number) => {
      const a = afterEnter(['row'])
      a.t[slow] = () => new Promise((settle) => setTimeout(settle, ms))
      expect(await a.send()).toEqual({ result: ok, ended: ms })
      expect(a.t.looks).toEqual(['row #1'])
      return a.t.keys
    }
    expect(await after(1_000)).toEqual([])
    expect(await after(400)).toEqual(['M-m at 400'])
  })

  it('presses it for a message typed while its engine started, whose first conversation was bound since', async () => {
    const a = afterEnter(['row'], { session: { sessionId: '', boundAt: null, launch: { state: 'ready' }, processIdentity: null } })
    a.t.onLook = () => { a.t.session = { ...a.t.session!, launch: undefined, sessionId: 's9', boundAt: 2 } }
    expect(await a.send()).toEqual({ result: ok, ended: 0 })
    expect(a.t.keys).toEqual(['M-m at 0'])
  })

  it.each([
    ['refused', terminalActionRejected('no'), 'none'],
    ['that may have gone in', terminalActionPossiblyExecuted('timed out'), 'alt-m'],
  ])('never presses a second key after one %s', async (_what, keyResult, key) => {
    const a = afterEnter(['row'])
    a.t.keyResult = keyResult
    expect(await a.send()).toEqual({ result: ok, ended: 0 })
    expect(a.t).toMatchObject({ keys: ['M-m at 0'], looks: ['row #1'] })
    expect(said('log')).toEqual([`[inject] h1 next key · ${key} · looks=1 · 0 ms`])
  })

  // Read as a failed write, the message would be sent a second time.
  it.each([['the capture', 'onLook'], ['the reading', 'onRead'], ['the key', 'leased']] as const)('answers for the message as written when %s throws after its Enter, and logs the kind alone', async (_what, at) => {
    const a = afterEnter(['row'])
    a.t[at] = () => { throw Object.assign(new Error('the ask, row #1'), { code: 'EPIPE' }) }
    expect(await a.send()).toEqual({ result: ok, ended: 0 })
    expect(a.t).toMatchObject({ typed: ['the ask', 'Enter'], keys: [] })
    expect(said('warn')).toEqual(['[inject] h1 next key failed · EPIPE'])
  })

  it('does not look when the policy names no key after an Enter, or the message\'s Enter was not pressed', async () => {
    const { keyAfterEnter: _asked, ...never } = ASKS
    const cases: Array<[string, Parameters<typeof afterEnter>[1], TerminalActionResult]> = [
      ['a policy without it', { policy: never }, ok],
      ['no policy', { policy: null as never }, ok],
      ['a submit refused', { submitted: terminalActionNotStarted(TERMINAL_LEASE_REFUSED) }, terminalActionNotStarted(TERMINAL_LEASE_REFUSED)],
      ['one that may have been pressed', { submitted: terminalActionPossiblyExecuted('timed out') }, terminalActionPossiblyExecuted('timed out')],
    ]
    for (const [name, over, result] of cases) {
      const a = afterEnter(['row'], over)
      expect(await a.send(), name).toEqual({ result, ended: 0 })
      expect(a.t, name).toMatchObject({ keys: [], looks: [], asked: [] })
      expect(said('log'), name).toEqual([])
    }
    // Withheld: a dialog opened as it was typed.
    const withheld = afterEnter(['row'])
    let captures = 0
    withheld.run.terminal.captureTerminal = async () => ++captures === 1 ? 'before' : 'row permission_open'
    const written = messageWriter(withheld.run, withheld.left)('h1', 'the ask')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await written).toEqual(terminalEnterWithheld('permission_open'))
    expect(captures).toBe(2)
    expect(withheld.t).toMatchObject({ typed: ['the ask'], keys: [], asked: [] })
  })

  it.each([
    ['a1', '✻ Pondering… (12s · esc to interrupt)\n\n────────────\n❯ \n────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt\n'],
    ['cx', '◦ Working (5s • esc to interrupt)\n\n\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\n\n  100% context left'],
  ])('costs the engine of %s nothing: read before the paste and before its Enter alone, answered as its Enter is pressed', async (id, pane) => {
    const nextKey = vi.fn(inlineSubmission.nextKey)
    const run = deps({ submission: { ...inlineSubmission, nextKey } })
    run.setPane(pane)
    let enteredAt = -1
    vi.mocked(run.deps.terminal.submitTerminalAction).mockImplementation(async (_id, _text, options) => {
      await options!.beforeEnter!()
      enteredAt = Date.now()
      return ok
    })
    let endedAt = -2
    const written = messageWriter(run.deps, new LeftInBox({ ...run.deps, mark: () => {} }))(id, 'the ask').then((result) => { endedAt = Date.now(); return result })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await written).toBe(ok)
    expect(endedAt).toBe(enteredAt)
    expect(run.deps.terminal.captureTerminal).toHaveBeenCalledTimes(2)
    expect(run.deps.terminal.keyTerminalAction).not.toHaveBeenCalled()
    expect(nextKey).not.toHaveBeenCalled()
    expect(said('log')).toEqual([])
  })
})

describe('a message whose end opens the engine\'s list of suggestions', () => {
  beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  /** A list opened by an `@` that follows no letter or digit, while no space follows it. */
  const OPENS: SubmissionPolicy = { ...ASKS, opensList: /(?:^|[^\p{L}\p{N}])@[^@\s]*$/u }
  const typed = async (text: string, policy = OPENS) => {
    const a = afterEnter(['row'], { policy })
    expect((await a.send(text)).result).toEqual(ok)
    expect(a.t.typed).toHaveLength(2)
    expect(a.t.typed[1]).toBe('Enter')
    return a.t.typed[0]
  }

  // The message's Enter would take the list's first row instead of sending.
  it.each(['thanks @sam', '@', '(@sam', '@docs/@sam', '@@sam', 'one\n@sam'])('is typed with one space after it: %j', async (text) => {
    expect(await typed(text)).toBe(`${text} `)
  })

  it('has its space after the text a submit pastes, whose last newlines are stripped', async () => {
    expect(await typed('thanks @sam\n')).toBe('thanks @sam ')
    expect(await typed('thanks @sam\r\n\n')).toBe('thanks @sam ')
  })

  it.each(['', 'thanks', 'joe@sam', '@sam thanks', '@sam\nthanks', '@sam ', '@sam\t', '@sam \n', 'thanks\n', '/model '])('is typed as it came when its end opens none: %j', async (text) => {
    expect(await typed(text)).toBe(text)
  })

  it.each([['a policy without the pattern', ASKS], ['no policy', null as never]])('is typed as it came for an engine with %s', async (_what, policy) => {
    for (const text of ['thanks @sam', 'thanks @sam\n']) expect(await typed(text, policy)).toBe(text)
  })

  // 28 KB is the longest paste known to submit. The bound is far over a pass (about 1 ms) and under one that starts again at each
  // character; the clock is the process's own, as the tests' stands still.
  it.each(['@', 'a', '@a'])('is told in one pass of 28 KB of %j, a space after it or none', async (of) => {
    const long = of.repeat(28 * 1024 / of.length)
    for (const text of [long, `${long} `, `@${long}`, `@${long} `]) {
      const before = process.cpuUsage()
      await typed(text)
      const { user, system } = process.cpuUsage(before)
      expect((user + system) / 1_000).toBeLessThan(200)
    }
  })

  it('keeps its space out of every other copy: what the engine is asked with, what is kept as left in the box', async () => {
    const asked = afterEnter(['row'], { policy: OPENS })
    await asked.send('thanks @sam')
    expect(asked.t.askedOf).toEqual(['thanks @sam'])
    const stopped = afterEnter(['row'], { policy: OPENS })
    const kept = vi.spyOn(stopped.left, 'typed')
    const submit = stopped.run.terminal.submitTerminalAction
    stopped.run.terminal.submitTerminalAction = (id, text, options) => { stopped.left.stop('h1'); return submit(id, text, options) }
    const written = messageWriter(stopped.run, stopped.left)('h1', 'thanks @sam')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await written).toEqual(terminalEnterWithheld('stopped'))
    expect(stopped.t.typed).toEqual(['thanks @sam '])
    expect(kept.mock.calls.map(([, text]) => text)).toEqual(['thanks @sam'])
  })

  it('is looked for on the screen, and known in the engine\'s record, without its space', async () => {
    const read = vi.fn<InputDeps['submission']['read']>(async () => ({ draft: false, composer: true, nativeDraft: 'clear', box: 'empty' }))
    const echo = vi.fn<InputDeps['submission']['echo']>(async () => null)
    const run = deps({ submission: { ...inlineSubmission, policy: () => ({ ...OPENS, keyAfterEnter: undefined }), read, echo } })
    const { input, submitAgent } = createInput(run.deps)
    const receipt = vi.fn()
    submitAgent('a1', 'thanks @sam', undefined, receipt)
    await vi.advanceTimersByTimeAsync(OPENS.verifyMs + 100)
    expect(run.calls).toContain('submit a1 thanks @sam ')
    expect(read.mock.calls.map(([, , prompt]) => prompt)).toEqual(['thanks @sam'])
    input.onTurnStarted('a1', 'thanks @sam')
    await vi.advanceTimersByTimeAsync(0)
    expect(receipt.mock.calls).toEqual([['started']])
    expect(echo).not.toHaveBeenCalled()
    input.forget('a1')
  })
})

describe('keys a client presses (agent_keys)', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  const pane = { agentId: 'h1', engine: 'claude' } as RegisteredSession
  const here = (id: string) => id === 'h1' || id === 'h2' ? { ...pane, agentId: id } : undefined
  const busy = { ok: false, code: 'PANE_BUSY', pressed: 0 }
  /** The device's pane lock, the one every write into a pane takes, with nothing else of a device. */
  const paneLock = (over: Partial<DeviceInputDeps> = {}) => new AutonomousDeviceInput({
    getSession: () => pane, validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
    capture: async () => '› ', submission: inlineSubmission, acquireControl: () => () => {}, legacySubmit: vi.fn(),
    legacyCancel: () => false, onDelivery: vi.fn(), onInputStatus: vi.fn(), ...over,
  })

  /** The door over fakes and the device's own pane lock: each key the terminal is asked for is written down as
   *  `<agent> <key>` as it is asked, and taken unless `taken` says otherwise; no caller holds a pane unless `held` says so. */
  function door(over: {
    resolve?: KeyRequestDeps['resolve']
    held?: KeyRequestDeps['held']
    moveGate?: MoveGate
    taken?: (agentId: string, key: string) => TerminalActionResult | Promise<TerminalActionResult>
    lock?: AutonomousDeviceInput
    writes?: string[]
  } = {}) {
    const writes = over.writes ?? [], lockedFor: string[] = []
    const lock = over.lock ?? paneLock()
    const press = createKeyRequest({
      resolve: over.resolve ?? here,
      held: over.held ?? (() => false),
      moveGate: over.moveGate ?? new MoveGate(),
      key: async (agentId, key) => {
        writes.push(`${agentId} ${key}`)
        return await over.taken?.(agentId, key) ?? ok
      },
      alone: (agentId, until, write) => { lockedFor.push(agentId); return lock.exclusiveWrite(agentId, until, write) },
      typed: () => {},
    })
    const ask = (payload: Record<string, unknown>) => new Promise<Record<string, unknown>>((answer) => press(payload, answer))
    return { press, ask, writes, lockedFor }
  }
  const gate = () => {
    let open!: () => void
    const shut = new Promise<void>((resolve) => { open = resolve })
    return { shut, open: () => open() }
  }

  it('presses each key in order with the pane alone, and answers ok with how many', async () => {
    const { ask, writes, lockedFor } = door()
    expect(await ask({ agentId: 'h1', keys: ['Down', 'Enter'] })).toEqual({ ok: true, pressed: 2 })
    expect(writes).toEqual(['h1 Down', 'h1 Enter'])
    expect(lockedFor).toEqual(['h1'])
    expect(await ask({ agentId: 'h1', keys: ['Escape', 'C-c', '2'] })).toEqual({ ok: true, pressed: 3 })
    expect(await ask({ agentId: 'h1', keys: Array(16).fill('Tab') })).toEqual({ ok: true, pressed: 16 })
    expect(writes).toHaveLength(2 + 3 + 16)
  })

  it.each<[string, Record<string, unknown>]>([
    ['no keys', { agentId: 'h1', keys: [] }],
    ['17 keys', { agentId: 'h1', keys: Array(17).fill('Down') }],
    ['a letter among them', { agentId: 'h1', keys: ['Enter', 'x'] }],
    ['a name in another case', { agentId: 'h1', keys: ['enter'] }],
    ['a member every object has, not a key', { agentId: 'h1', keys: ['toString'] }],
    ['a number for a digit', { agentId: 'h1', keys: [2] }],
    ['one key, not a list', { agentId: 'h1', keys: 'Enter' }],
    ['a path for an agent', { agentId: '../x', keys: ['Enter'] }],
    ['no agent', { keys: ['Enter'] }],
    ['an engine that is no name', { agentId: 'h1', keys: ['Enter'], engine: 7 }],
    ['a deadline that is no time', { agentId: 'h1', keys: ['Enter'], deadlineMs: '1765200000000' }],
    ['a deadline that is no number', { agentId: 'h1', keys: ['Enter'], deadlineMs: Number.NaN }],
  ])('refuses %s as INVALID_REQUEST, before any key', async (_case, payload) => {
    const { ask, writes, lockedFor } = door()
    expect(await ask(payload)).toEqual({ ok: false, code: 'INVALID_REQUEST', pressed: 0 })
    expect(writes).toEqual([])
    expect(lockedFor).toEqual([])
  })

  it('answers AGENT_NOT_FOUND for an agent not here, and AGENT_CHANGED for one gone by its turn, pressing nothing', async () => {
    const absent = door()
    expect(await absent.ask({ agentId: 'h9', keys: ['Enter'] })).toEqual({ ok: false, code: 'AGENT_NOT_FOUND', pressed: 0 })
    expect(absent.lockedFor).toEqual([])
    const gone = door({ resolve: vi.fn().mockReturnValueOnce(pane).mockReturnValue(undefined) })
    expect(await gone.ask({ agentId: 'h1', keys: ['Enter'] })).toEqual({ ok: false, code: 'AGENT_CHANGED', pressed: 0 })
    expect(gone.lockedFor).toEqual(['h1'])
    expect(gone.writes).toEqual([])
  })

  // The same harness is the same agent id running the same engine (the plan's decision 2): a "Change agent" to another
  // engine while a request waited is another harness, which its sender never saw.
  it('presses only in the harness its sender named: another engine, as it comes or by its turn, is AGENT_CHANGED', async () => {
    const now = door()
    expect(await now.ask({ agentId: 'h1', keys: ['Enter'], engine: 'codex' })).toEqual({ ok: false, code: 'AGENT_CHANGED', pressed: 0 })
    expect(now.lockedFor).toEqual([])
    expect(await now.ask({ agentId: 'h1', keys: ['Enter'], engine: 'claude' })).toEqual({ ok: true, pressed: 1 })
    let engine: RegisteredSession['engine'] = 'claude'
    const first = gate()
    const t = door({ resolve: (id) => ({ ...pane, agentId: id, engine }), taken: async (_id, key) => { if (key === 'Down') await first.shut; return ok } })
    const one = t.ask({ agentId: 'h1', keys: ['Down'] })
    const two = t.ask({ agentId: 'h1', keys: ['Enter'], engine: 'claude' })
    engine = 'codex'
    first.open()
    expect(await one).toEqual({ ok: true, pressed: 1 })
    expect(await two).toEqual({ ok: false, code: 'AGENT_CHANGED', pressed: 0 })
    expect(t.writes).toEqual(['h1 Down'])
  })

  it('stops at the first key the terminal does not take, and says which, how many went in before it, and whether it may have', async () => {
    const refused = door({ taken: (_id, key) => key === 'Up' ? { state: 'failed', dispatch: 'not_started', reason: 'terminal lease refused' } : ok })
    expect(await refused.ask({ agentId: 'h1', keys: ['Enter', 'Up', 'Enter'] })).toEqual({ ok: false, code: 'KEY_NOT_TAKEN', key: 'Up', pressed: 1 })
    expect(refused.writes).toEqual(['h1 Enter', 'h1 Up'])
    // A key that may have gone in says so: nothing after it is pressed on a guess, and its client never presses it again as
    // one the terminal surely did not take.
    const unsure = door({ taken: () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' }) })
    expect(await unsure.ask({ agentId: 'h1', keys: ['Escape', 'Enter'] }))
      .toEqual({ ok: false, code: 'KEY_NOT_TAKEN', key: 'Escape', pressed: 0, possibly: true })
    expect(unsure.writes).toEqual(['h1 Escape'])
  })

  it('takes a key whose press threw as one that may have gone in, and the pane takes the next request', async () => {
    const { ask, writes } = door({ taken: (_id, key) => { if (key === 'Tab') throw new Error('pane gone'); return ok } })
    expect(await ask({ agentId: 'h1', keys: ['Tab', 'Enter'] })).toEqual({ ok: false, code: 'KEY_NOT_TAKEN', key: 'Tab', pressed: 0, possibly: true })
    expect(await ask({ agentId: 'h1', keys: ['Enter'] })).toEqual({ ok: true, pressed: 1 })
    expect(writes).toEqual(['h1 Tab', 'h1 Enter'])
  })

  it('presses one request at a time in a pane, never holding another pane\'s', async () => {
    // The pane is the request's alone while it presses: a second request's keys never land between the first's (the
    // Swarm's door found they did, 4a9f32e1f2).
    const first = gate()
    const { ask, writes } = door({ taken: async (id, key) => { if (id === 'h1' && key === 'Down') await first.shut; return ok } })
    const one = ask({ agentId: 'h1', keys: ['Down', 'Enter'] })
    const two = ask({ agentId: 'h1', keys: ['Up'] })
    expect(await ask({ agentId: 'h2', keys: ['Escape'] })).toEqual({ ok: true, pressed: 1 })
    expect(writes).toEqual(['h1 Down', 'h2 Escape'])
    first.open()
    expect(await one).toEqual({ ok: true, pressed: 2 })
    expect(await two).toEqual({ ok: true, pressed: 1 })
    expect(writes).toEqual(['h1 Down', 'h2 Escape', 'h1 Enter', 'h1 Up'])
  })

  it('refuses a ninth request on one pane at once, as PANE_BUSY, and takes requests again once they are pressed', async () => {
    const held = gate()
    const { press, ask } = door({ taken: async (id) => { if (id === 'h1') await held.shut; return ok } })
    const eight = Array.from({ length: 8 }, () => ask({ agentId: 'h1', keys: ['Enter'] }))
    const answers: Array<Record<string, unknown>> = []
    press({ agentId: 'h1', keys: ['Enter'] }, (answer) => answers.push(answer))
    expect(answers).toEqual([busy])
    expect(await ask({ agentId: 'h2', keys: ['Enter'] })).toEqual({ ok: true, pressed: 1 })
    held.open()
    expect(await Promise.all(eight)).toEqual(Array(8).fill({ ok: true, pressed: 1 }))
    expect(await ask({ agentId: 'h1', keys: ['Enter'] })).toEqual({ ok: true, pressed: 1 })
  })

  it('waits for a Device write on the pane to end, then presses, never between its writes', async () => {
    vi.useFakeTimers()
    const typing = gate(), writes: string[] = []
    const device = paneLock({
      inject: async (id, text) => { writes.push(`${id} device: ${text}`); await typing.shut; writes.push(`${id} device: typed`); return true },
    })
    const t = door({ lock: device, writes })
    device.submit('h1', 'from the lamp', 'lamp-1')
    await vi.advanceTimersByTimeAsync(0)
    const keys = t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['h1 device: from the lamp'])
    typing.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(await keys).toEqual({ ok: true, pressed: 2 })
    expect(writes).toEqual(['h1 device: from the lamp', 'h1 device: typed', 'h1 Down', 'h1 Enter'])
    device.forget('h1')
  })

  // #4886's review: the keys took the lock every write takes, which runs the core's own writes at once, so a message's paste
  // and its Enter, a retry's keys, or a question's answer under its own lease could come between them.
  it('waits for a write in the pane, a message\'s paste and its Enter, and holds every write that comes while it presses', async () => {
    const writes: string[] = []
    const message = gate(), keys = gate()
    const lock = paneLock()
    const t = door({ lock, writes, taken: async (_id, key) => { if (key === 'Down') await keys.shut; return ok } })
    const pasted = lock.legacyWrite('h1', async () => { writes.push('h1 message: paste'); await message.shut; writes.push('h1 message: Enter') })
    const pressed = t.ask({ agentId: 'h1', keys: ['C-c', 'Down', 'Enter'] })
    await Promise.resolve()
    expect(writes).toEqual(['h1 message: paste'])
    message.open()
    await pasted
    await vi.waitFor(() => expect(writes).toEqual(['h1 message: paste', 'h1 message: Enter', 'h1 C-c', 'h1 Down']))
    const retry = lock.legacyWrite('h1', async () => { writes.push('h1 retry: Enter') })
    keys.open()
    expect(await pressed).toEqual({ ok: true, pressed: 3 })
    await retry
    expect(writes).toEqual(['h1 message: paste', 'h1 message: Enter', 'h1 C-c', 'h1 Down', 'h1 Enter', 'h1 retry: Enter'])
  })

  it('waits for the key an engine names after a message\'s Enter too, pressed in that message\'s write', async () => {
    vi.useFakeTimers()
    const lock = paneLock(), a = afterEnter(['empty', 'empty', 'row'])
    const t = door({ lock, writes: a.t.keys })
    const written = lock.legacyWrite('h1', () => a.write('h1', 'the ask'))
    await vi.advanceTimersByTimeAsync(50)
    expect(a.t.typed).toEqual(['the ask', 'Enter'])
    const pressed = t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await written).toBe(ok)
    expect(await pressed).toEqual({ ok: true, pressed: 2 })
    expect(a.t.keys).toEqual(['M-m at 200', 'h1 Down', 'h1 Enter'])
  })

  it('answers PANE_BUSY while a caller holds the pane (a question being answered, a picker), pressing nothing', async () => {
    let holding = true
    const t = door({ held: () => holding })
    expect(await t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })).toEqual(busy)
    expect(t.writes).toEqual([])
    holding = false
    expect(await t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })).toEqual({ ok: true, pressed: 2 })
  })

  // A move holds what reaches the agent while its engine stops in one pane and starts in another (lib/hostMove/gate.ts):
  // a key pressed then lands in the pane being replaced.
  it('presses nothing while the agent changes host, PANE_BUSY, counted as in use, and presses once the move lets it go', async () => {
    const moveGate = new MoveGate()
    const t = door({ moveGate })
    moveGate.hold('h1')
    expect(await t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })).toEqual(busy)
    expect(t.writes).toEqual([])
    expect(moveGate.touched('h1')).toBe(true)
    await moveGate.release('h1')
    expect(await t.ask({ agentId: 'h1', keys: ['Down', 'Enter'] })).toEqual({ ok: true, pressed: 2 })
    expect(t.writes).toEqual(['h1 Down', 'h1 Enter'])
  })

  it('stops at the key a move began before, the keys before it pressed, it and the rest not', async () => {
    const moveGate = new MoveGate()
    const t = door({ moveGate, taken: (id, key) => { if (key === 'Down') moveGate.hold(id); return ok } })
    expect(await t.ask({ agentId: 'h1', keys: ['Down', 'Enter', 'Enter'] })).toEqual({ ok: false, code: 'KEY_NOT_TAKEN', key: 'Enter', pressed: 1 })
    expect(t.writes).toEqual(['h1 Down'])
  })

  it('as the core wires it: a message goes whole before the keys, a held control refuses them, and none is taken while they press', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = deps()
    const typing = gate()
    vi.mocked(run.deps.terminal.submitTerminalAction).mockImplementation(async (id: string, text: string) => {
      run.calls.push(`paste ${id} ${text}`); await typing.shut; run.calls.push(`Enter ${id}`); return ok
    })
    const inputs = createInput(run.deps)
    const press = createKeyRequest({
      resolve: (id) => agents.get(id), held: (id) => inputs.input.controlHeld(id), moveGate: new MoveGate(),
      key: (id, key) => run.deps.terminal.keyTerminalAction(id, key),
      alone: (id, until, write) => inputs.deviceInput.exclusiveWrite(id, until, write),
      typed: (id) => inputs.input.personTyped(id),
    })
    const ask = (payload: Record<string, unknown>) => new Promise<Record<string, unknown>>((answer) => press(payload, answer))
    const typed = () => run.calls.filter((call) => /^(paste|Enter|key)/.test(call))
    inputs.submitAgent('a1', 'hello')
    await vi.advanceTimersByTimeAsync(0)
    expect(typed()).toEqual(['paste a1 hello'])
    const keys = ask({ agentId: 'a1', keys: ['Down', 'Enter'] })
    await vi.advanceTimersByTimeAsync(0)
    typing.open()
    expect(await keys).toEqual({ ok: true, pressed: 2 })
    expect(typed()).toEqual(['paste a1 hello', 'Enter a1', 'key a1 Down', 'key a1 Enter'])
    // A question being answered holds its pane and pins its lease: the keys are refused, and its lease left alone.
    const release = inputs.acquireTerminalControl('cx', { forAnswer: true })!
    expect(await ask({ agentId: 'cx', keys: ['Escape'] })).toEqual(busy)
    release()
    // While the keys press, no question or picker takes the pane: its keys would land between them, on its pinned lease.
    const pressing = gate()
    vi.mocked(run.deps.terminal.keyTerminalAction).mockImplementationOnce(async (id: string, key: string) => {
      run.calls.push(`key ${id} ${key}`); await pressing.shut; return ok
    })
    const escape = ask({ agentId: 'cx', keys: ['Escape', 'Enter'] })
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(run.deps.terminal.pinTerminalControl).mockClear()
    expect(inputs.acquireTerminalControl('cx', { forAnswer: true })).toBeNull()
    expect(run.deps.terminal.pinTerminalControl).not.toHaveBeenCalled()
    pressing.open()
    expect(await escape).toEqual({ ok: true, pressed: 2 })
    const after = inputs.acquireTerminalControl('cx', { forAnswer: true })
    expect(after).not.toBeNull()
    after!()
  })

  // A request pressed long after its sender gave up lands on whatever the pane shows by then (#4886's review): a Device
  // write can hold the pane for good, and nothing bounded the wait.
  it('waits for its pane 8 s at most, or to its sender\'s deadline when sooner, then answers PANE_BUSY and never presses', async () => {
    vi.useFakeTimers()
    const lock = paneLock(), stuck = gate()
    const writing = lock.legacyWrite('h1', () => stuck.shut)
    const t = door({ lock })
    const answers: Array<[string, Record<string, unknown>]> = []
    t.press({ agentId: 'h1', keys: ['Enter'] }, (answer) => answers.push(['none given', answer]))
    t.press({ agentId: 'h1', keys: ['Enter'], deadlineMs: Date.now() + 2_000 }, (answer) => answers.push(['sooner', answer]))
    t.press({ agentId: 'h1', keys: ['Enter'], deadlineMs: Date.now() + 60_000 }, (answer) => answers.push(['later', answer]))
    await vi.advanceTimersByTimeAsync(1_999)
    expect(answers).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(answers).toEqual([['sooner', busy]])
    await vi.advanceTimersByTimeAsync(5_999)
    expect(answers).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(answers).toEqual([['sooner', busy], ['none given', busy], ['later', busy]])
    stuck.open()
    await writing
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.writes).toEqual([])
    // A deadline already past is refused, though the pane is free; then the pane takes the next request.
    expect(await t.ask({ agentId: 'h1', keys: ['Enter'], deadlineMs: Date.now() - 1 })).toEqual(busy)
    expect(t.writes).toEqual([])
    expect(await t.ask({ agentId: 'h1', keys: ['Enter'] })).toEqual({ ok: true, pressed: 1 })
  })

  it('logs a line a request: the agent\'s short id, how many keys and what came of them, never a key', async () => {
    vi.useFakeTimers()
    let holding = false
    const lock = paneLock()
    const { ask } = door({
      lock,
      resolve: () => pane,
      held: () => holding,
      taken: (_id, key) => {
        if (key === 'Up') return { state: 'unknown', dispatch: 'possibly_executed', reason: 'timed out' }
        if (key === 'Tab') throw new TypeError('pane gone')
        return ok
      },
    })
    await ask({ agentId: '0123456789abcdef', keys: ['Down', 'Enter'] })
    await ask({ agentId: '0123456789abcdef', keys: ['Enter', 'Up', 'Enter'] })
    await ask({ agentId: '0123456789abcdef', keys: ['Tab'] })
    await ask({ agentId: '../x', keys: ['Enter'] })
    await ask({ agentId: 'h1', keys: 'Enter' })
    await ask({ agentId: 'h1', keys: ['Enter'], engine: 'codex' })
    holding = true
    await ask({ agentId: 'h1', keys: ['Enter'] })
    holding = false
    void lock.legacyWrite('h1', () => new Promise(() => {}))
    const waited = ask({ agentId: 'h1', keys: ['Enter'] })
    await vi.advanceTimersByTimeAsync(8_000)
    await waited
    expect(vi.mocked(console.log).mock.calls.map(([line]) => line)).toEqual([
      '[keys] 01234567 2 keys · ok',
      '[keys] 01234567 3 keys · KEY_NOT_TAKEN after 1 · possibly_executed',
      '[keys] 01234567 1 keys · KEY_NOT_TAKEN after 0 · TypeError',
      '[keys] - 1 keys · INVALID_REQUEST',
      '[keys] h1 0 keys · INVALID_REQUEST',
      '[keys] h1 1 keys · AGENT_CHANGED',
      '[keys] h1 1 keys · PANE_BUSY · control held',
      '[keys] h1 1 keys · PANE_BUSY · not free in time',
    ])
  })
})
