import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readInlineScreen } from '../../testing/inlineScreen.js'
import type { ScreenReader } from '../../lib/screenReader.js'
import { screenFor } from '../../engines/screens.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectCloseActivity, type AgentCloseRequest, type CloseAgentServiceDeps } from '../../lib/closeAgentService.js'
import { projectDisplayName, type RegisteredSession } from '../../lib/registry.js'
import { CLOSE_READ_RECONNECT_MS, createAgentClosing, createCloseRequests, type ClosingDeps } from './close.js'
import * as TAKEOVER from '../../lib/__fixtures__/takeoverScreens.js'
import { closeSqliteHandles } from '../../lib/sqliteBuiltin.js'
import { fixtureStore } from '../../testing/fixtureStore.js'
import { env } from '../../config/env.js'
import { nativeOpenFiles } from '../../lib/nativeConversation.js'

vi.mock('../../lib/nativeConversation.js', async (real) => ({
  ...await real<typeof import('../../lib/nativeConversation.js')>(),
  nativeOpenFiles: vi.fn(async () => []),
}))

// The real close service, recording what it was built with so its callbacks can be driven directly.
vi.mock('../../lib/closeAgentService.js', async (real) => {
  const actual = await real<typeof import('../../lib/closeAgentService.js')>()
  class RecordingCloseAgentService extends actual.CloseAgentService {
    constructor(readonly given: CloseAgentServiceDeps) { super(given) }
  }
  return { ...actual, CloseAgentService: RecordingCloseAgentService, inspectCloseActivity: vi.fn(() => 'idle') }
})

const row = (over: Partial<RegisteredSession> = {}) =>
  ({ agentId: 'a1', sessionId: 's1', engine: 'claude', cwd: '/work/app', registeredAt: 0, ...over }) as RegisteredSession

function setup(over: Partial<ClosingDeps> = {}, advertised: RegisteredSession[] = [], current = row()) {
  const deps: ClosingDeps = {
    readScreen: readInlineScreen,
    registry: { advertised: vi.fn(() => advertised), byAgent: vi.fn(() => current) } as unknown as ClosingDeps['registry'],
    cleanupTabs: { refresh: vi.fn(async () => {}), isHidden: vi.fn(() => true), assertHidden: vi.fn(async () => {}) },
    watcher: { pollSession: vi.fn(async () => {}) } as unknown as ClosingDeps['watcher'],
    captureTerminal: vi.fn(async () => 'screen'),
    sessionTurnState: vi.fn(() => false),
    nativeRecoveryReady: vi.fn(() => true),
    openQuestions: { has: vi.fn(() => false) },
    terminals: { captureRetained: vi.fn(async () => ({ state: 'succeeded', value: 'scrollback' })) } as unknown as ClosingDeps['terminals'],
    sessionCheckpoints: { save: vi.fn(async () => {}) } as unknown as ClosingDeps['sessionCheckpoints'],
    stopAgent: vi.fn(async () => {}),
    announceSession: vi.fn(),
    engineReady: vi.fn(async () => {}),
    ...over,
  }
  const closing = createAgentClosing(deps)
  const close = (closing.closeAgentService as unknown as { given: CloseAgentServiceDeps }).given
  return { deps, closing, close }
}

describe('closing agents no window shows', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it('builds the close service on the registry and the open tabs, stopping and announcing as elsewhere', () => {
    const { deps, close } = setup()
    expect(close.registry).toBe(deps.registry)
    expect(close.openTabs).toBe(deps.cleanupTabs)
    expect(close.stop).toBe(deps.stopAgent)
    expect(close.changed).toBe(deps.announceSession)
  })

  it('hands the close service the count of background commands it was given, or none', () => {
    const backgroundCommands = vi.fn(async () => 1)
    expect(setup({ backgroundCommands }).close.backgroundCommands).toBe(backgroundCommands)
    expect(setup().close.backgroundCommands).toBeUndefined()
  })

  // Claude Code 2.1.351's screens, as captured or built from source (#5622), and the trust prompts' fixtures.
  const claudeScreen = (file: string): [string, string] =>
    [file, readFileSync(new URL(`../../engines/claude/__fixtures__/${file}`, import.meta.url), 'utf8')]
  const atStartup = (screen: string, engine: RegisteredSession['engine'] = 'claude') =>
    setup({ captureTerminal: vi.fn(async () => screen) }).close.atStartupQuestion!(row({ sessionId: '', engine }))

  it.each<[string, string, RegisteredSession['engine']?]>([
    ...['trust-2.1.351-100x30.txt', 'mcp-approve-one-2.1.351-100x30.txt', 'claudemd-external-imports-2.1.351-100x30.txt',
      'bypass-warning-2.1.351-100x30.txt', 'apikey-approve-2.1.351-100x30.txt', 'org-settings-2.1.351-from-source.txt',
      'fullscreen-offer-2.1.351-100x30.txt'].map(claudeScreen),
    ['CLAUDE_TRUST_PROMPT', TAKEOVER.CLAUDE_TRUST_PROMPT],
    ['CODEX_TRUST_PROMPT', TAKEOVER.CODEX_TRUST_PROMPT, 'codex'],
  ])('reads from its pane that it waits at %s, a screen its engine draws before any conversation (#5640)', async (_name, screen, engine) => {
    expect(await atStartup(screen, engine)).toBe(true)
  })
  it.each<[string, string]>([
    ...['cross-session-held-2.1.351-100x30.txt', 'mcp-elicitation-form-2.1.351-100x30.txt', 'auto-mode-cant-check-2.1.351-100x30.txt',
      'resume-2.1.351-from-source.txt', 'credits-2.1.351-from-source.txt', 'account-2.1.351-from-source.txt',
      'question-2opt-2.1.339-60x13.txt'].map(claudeScreen),
    ['a plain screen', 'screen'],
  ])('does not read %s as a screen drawn before any conversation (#5640)', async (_name, screen) => {
    expect(await atStartup(screen)).toBe(false)
  })

  it('knows a close of one already closed: not live, and kept stopped with the conversation the close names', () => {
    const live = row({ agentId: 'live' })
    const kept = row({ agentId: 'kept', sessionId: 's-kept', registeredAt: 5 })
    const registry = { byAgent: vi.fn((id: string) => (id === 'live' ? live : undefined)) } as unknown as ClosingDeps['registry']
    const stoppedAgents = { get: vi.fn((id: string) => (id === 'kept' || id === 'live' ? kept : null)), resumeReservedAt: vi.fn((_id: string): number | null => null) }
    const { close } = setup({ registry, stoppedAgents })
    const asked = (agentId: string, over: Record<string, string> = {}) => ({ agentId, sessionId: 's-kept', createdAt: new Date(5).toISOString(), mode: 'now' as const, ...over })
    expect(close.closedAlready!(asked('kept'))).toBe(kept)
    // Asked before its conversation was known: the creation alone.
    expect(close.closedAlready!(asked('kept', { sessionId: '' }))).toBe(kept)
    expect(close.closedAlready!(asked('kept', { sessionId: 's-other' }))).toBeNull()
    expect(close.closedAlready!(asked('kept', { createdAt: new Date(6).toISOString() }))).toBeNull()
    expect(close.closedAlready!(asked('live'))).toBeNull()
    expect(close.closedAlready!(asked('gone'))).toBeNull()
    // Being resumed: about to be live again, not closed.
    stoppedAgents.resumeReservedAt.mockReturnValueOnce(1)
    expect(close.closedAlready!(asked('kept'))).toBeNull()
    // A record that cannot be read says nothing.
    stoppedAgents.get.mockImplementationOnce(() => { throw new Error('unreadable') })
    expect(close.closedAlready!(asked('kept'))).toBeNull()
    // A core that keeps no stopped agents knows none closed.
    expect(setup({ registry }).close.closedAlready!(asked('kept'))).toBeNull()
  })

  describe('what an agent is doing', () => {
    it('uses the registry and turn holds when the core has no separate native recovery gate', async () => {
      expect(await setup({ nativeRecoveryReady: undefined }).close.activity(row())).toEqual({ activity: 'idle', dialog: null })
    })

    it('reads its newest lines first, then its screen, its turn and whether it is asking', async () => {
      const { deps, close } = setup()
      expect(await close.activity(row())).toEqual({ activity: 'idle', dialog: null })
      expect(deps.watcher.pollSession).toHaveBeenCalledWith('s1')
      expect(deps.captureTerminal).toHaveBeenCalledWith('a1', 80)
      expect(deps.sessionTurnState).toHaveBeenCalledWith('s1')
      expect(deps.openQuestions.has).toHaveBeenCalledWith('s1')
      expect(inspectCloseActivity).toHaveBeenCalledWith(row(), screenFor('claude').inspect('screen'), false, false)
    })

    it('names the dialog its screen shows, and no dialog otherwise (#5479)', async () => {
      // The real rule, once a call: the module mock answers 'idle' for every other test here.
      const { inspectCloseActivity: real } = await vi.importActual<typeof import('../../lib/closeAgentService.js')>('../../lib/closeAgentService.js')
      const reading = screenFor('claude').inspect('screen')
      const at = (over: Partial<ClosingDeps>) => {
        vi.mocked(inspectCloseActivity).mockImplementationOnce(real)
        return setup(over).close.activity(row())
      }
      // A dialog inside an open turn: the turn waits on the person, not on the engine.
      expect(await at({ readScreen: vi.fn(async () => ({ ...reading, dialog: 'trust' as const })), sessionTurnState: vi.fn(() => true) }))
        .toEqual({ activity: 'needs_input', dialog: 'trust' })
      // A refusal of the conversation says so, for a restart into another home to go ahead at it (#5900); the flag alone.
      expect(await at({ readScreen: vi.fn(async () => ({ ...reading, dialog: 'open_elsewhere' as const, refusesConversation: true })) }))
        .toEqual({ activity: 'needs_input', dialog: 'open_elsewhere', refusesConversation: true })
      expect(await at({ readScreen: vi.fn(async () => ({ ...reading, dialog: 'open_elsewhere' as const })) }))
        .toEqual({ activity: 'needs_input', dialog: 'open_elsewhere' })
      // A question waits on the person too, and is answered as one: no dialog. Nor with no screen read at all.
      expect(await at({ openQuestions: { has: vi.fn(() => true) } })).toEqual({ activity: 'needs_input', dialog: null })
      expect(await at({ readScreen: vi.fn(async () => null), openQuestions: { has: vi.fn(() => true) } }))
        .toEqual({ activity: 'needs_input', dialog: null })
      expect(await at({ sessionTurnState: vi.fn(() => true) })).toEqual({ activity: 'working', dialog: null })
      // A screen with no composer it knows is unknown, and still no dialog.
      expect(await at({})).toEqual({ activity: 'unknown', dialog: null })
    })

    it('with no session yet, has no lines to read', async () => {
      const session = row({ sessionId: '' })
      const { deps, close } = setup({}, [], session)
      await close.activity(session)
      expect(deps.watcher.pollSession).not.toHaveBeenCalled()
    })

    it.each(['ENGINE_STALE_REPLY', 'ENGINE_UNAVAILABLE'])('reads once more after %s, once the restarted worker is linked again', async code => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const pollSession = vi.fn().mockRejectedValueOnce(Object.assign(new Error(code), { code })).mockResolvedValue(undefined)
      const session = row({ engine: 'codex' })
      const { deps, close } = setup({ watcher: { pollSession } as unknown as ClosingDeps['watcher'] }, [], session)
      expect(await close.activity(session)).toEqual({ activity: 'idle', dialog: null })
      expect(deps.engineReady).toHaveBeenCalledWith('codex', CLOSE_READ_RECONNECT_MS)
      expect(pollSession).toHaveBeenCalledTimes(2)
    })

    it.each(['ENGINE_TRANSCRIPT_CHANGED', 'ENGINE_TRANSCRIPT_REFUSED'])('holds %s before reading a screen or closing', async code => {
      const pollSession = vi.fn().mockRejectedValue(Object.assign(new Error(code), { code }))
      const { deps, close } = setup({ watcher: { pollSession } as never })
      await expect(close.activity(row())).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(pollSession).toHaveBeenCalledOnce()
      expect(deps.captureTerminal).not.toHaveBeenCalled()
      expect(deps.stopAgent).not.toHaveBeenCalled()
    })

    it.each(['ENGINE_UNAVAILABLE', 'ENGINE_TRANSCRIPT_CHANGED', 'ENGINE_TRANSCRIPT_REFUSED', 'DISK_UNREADABLE', undefined])(
      'retains a failed second activity read with its correct reason: %s', async code => {
        vi.spyOn(console, 'log').mockImplementation(() => {})
        const failure = code ? Object.assign(new Error(code), { code }) : null
        const pollSession = vi.fn().mockRejectedValueOnce(Object.assign(new Error('reconnect'), { code: 'ENGINE_UNAVAILABLE' }))
          .mockRejectedValueOnce(failure)
        const { close } = setup({ watcher: { pollSession } as never })
        const result = expect(close.activity(row()))
        if (code === 'ENGINE_UNAVAILABLE' || code === 'ENGINE_TRANSCRIPT_CHANGED' || code === 'ENGINE_TRANSCRIPT_REFUSED') {
          await result.rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
        } else await result.rejects.toBe(failure)
        expect(pollSession).toHaveBeenCalledTimes(2)
      })

    it('reads only once more, and never retries a failure that is not a worker\'s restart', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const stale = Object.assign(new Error('stale'), { code: 'ENGINE_STALE_REPLY' })
      const twice = vi.fn().mockRejectedValue(stale)
      const again = setup({ watcher: { pollSession: twice } as unknown as ClosingDeps['watcher'] })
      await expect(again.close.activity(row())).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(twice).toHaveBeenCalledTimes(2)
      for (const error of [new Error('disk gone'), null]) {
        const other = vi.fn().mockRejectedValue(error)
        const once = setup({ watcher: { pollSession: other } as unknown as ClosingDeps['watcher'] })
        await expect(once.close.activity(row())).rejects.toBe(error)
        expect(other).toHaveBeenCalledOnce()
        expect(once.deps.engineReady).not.toHaveBeenCalled()
      }
    })
  })

  describe('the same idle check, for one more caller', () => {
    const composer = (text: string) => `${'─'.repeat(60)}\n❯ ${text}\n${'─'.repeat(60)}\n  ? for shortcuts`

    it.each<[string, string, Partial<ClosingDeps>]>([
      ['idle', composer(''), {}],
      ['working', composer(''), { sessionTurnState: vi.fn(() => true) }],
      ['needs_input', composer(''), { openQuestions: { has: vi.fn(() => true) } }],
      ['draft', composer('half a thought'), {}],
    ])('answers %s as agent_close with mode inspect does', async (activity, screen, over) => {
      // The real rule, once for each of the two reads.
      const { inspectCloseActivity: real } = await vi.importActual<typeof import('../../lib/closeAgentService.js')>('../../lib/closeAgentService.js')
      vi.mocked(inspectCloseActivity).mockImplementationOnce(real).mockImplementationOnce(real)
      const session = row({ runtimes: [] })
      const registry = { byAgent: vi.fn(() => session), list: vi.fn(() => []) } as unknown as ClosingDeps['registry']
      const { closing } = setup({ registry, captureTerminal: vi.fn(async () => screen), ...over })
      expect(await closing.closeAgentService.request({ agentId: 'a1', sessionId: 's1', createdAt: new Date(0).toISOString(), mode: 'inspect' }))
        .toEqual({ activity })
      expect(await closing.idle.activity(session)).toEqual({ activity, dialog: null })
    })

    it('is current until a turn begins', () => {
      let turnOpen = false
      const { closing } = setup({ sessionTurnState: vi.fn(() => turnOpen) })
      expect(closing.idle.current(row())).toBe(true)
      turnOpen = true
      expect(closing.idle.current(row())).toBe(false)
    })

    it('is not current once a question opens, but for the refusal of a conversation its look read, whose dialog it is (#5900)', () => {
      let turnOpen = false
      const { closing } = setup({ openQuestions: { has: vi.fn(() => true) }, sessionTurnState: vi.fn(() => turnOpen) })
      expect(closing.idle.current(row())).toBe(false)
      expect(closing.idle.current(row(), true)).toBe(true)
      turnOpen = true
      expect(closing.idle.current(row(), true)).toBe(false)
    })

    it('counts the background commands, and says null when they cannot be known', async () => {
      const count = (backgroundCommands?: ClosingDeps['backgroundCommands']) => setup({ backgroundCommands }).closing.idle.backgroundCommands(row())
      expect(await count(async () => 2)).toBe(2)
      expect(await count(async () => { throw new Error('unreadable') })).toBeNull()
      expect(await count()).toBeNull()
    })
  })

  // Codex 0.180.0's and Antigravity 1.6.3's screens, as captured, and Claude Code's box.
  describe('what still runs once the turn is over, as an inspect says it', () => {
    const capture = (engine: string, name: string) =>
      readFileSync(new URL(`../../engines/${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const ONE_LEFT = capture('codex', 'stop-interrupted-command-left-0.180.0-80x24')
    const NONE_LEFT = capture('codex', 'stop-idle-0.180.0-80x24')
    const CLAUDE_BOX = `${'─'.repeat(60)}\n❯ \n${'─'.repeat(60)}\n  ? for shortcuts`

    const inspecting = async (engine: RegisteredSession['engine'], screen: string, over: Partial<ClosingDeps> = {}) => {
      // The real rule: the module mock answers 'idle' for every other test here, and for a screen that is no capture.
      const { inspectCloseActivity: real } = await vi.importActual<typeof import('../../lib/closeAgentService.js')>('../../lib/closeAgentService.js')
      if (screen !== 'screen') vi.mocked(inspectCloseActivity).mockImplementationOnce(real)
      const session = row({ engine, runtimes: [] })
      const registry = { byAgent: vi.fn(() => session), list: vi.fn(() => []) } as unknown as ClosingDeps['registry']
      const { deps, closing } = setup({ registry, captureTerminal: vi.fn(async () => screen), backgroundCommands: vi.fn(async () => null), ...over })
      const ask = (request: Partial<AgentCloseRequest> = {}) => closing.closeAgentService.request({
        agentId: 'a1', sessionId: 's1', createdAt: new Date(0).toISOString(), mode: 'inspect', ...request })
      return { deps, session, ask }
    }

    it('codex, idle, one drawn: the count, from one capture', async () => {
      const { deps, ask } = await inspecting('codex', ONE_LEFT)
      expect(await ask()).toEqual({ activity: 'idle', backgroundCommands: null, background: { count: 1 } })
      expect(deps.captureTerminal).toHaveBeenCalledTimes(1)
    })

    it('codex, idle, none drawn: none runs', async () => {
      expect(await (await inspecting('codex', NONE_LEFT)).ask()).toEqual({ activity: 'idle', backgroundCommands: null, background: { count: 0 } })
    })

    // On Windows its footer counts, as lib/backgroundCommands.spec.ts holds.
    it.skipIf(process.platform === 'win32')('claude, idle, two by the table, read once', async () => {
      const { deps, ask } = await inspecting('claude', CLAUDE_BOX, { backgroundCommands: vi.fn(async () => 2) })
      expect(await ask()).toEqual({ activity: 'idle', backgroundCommands: 2, background: { count: 2 } })
      expect(deps.backgroundCommands).toHaveBeenCalledTimes(1)
    })

    it('hermes: no field', async () => {
      const { ask } = await inspecting('hermes', 'screen', { backgroundCommands: vi.fn(async () => 2) })
      expect(await ask()).toEqual({ activity: 'idle', backgroundCommands: 2 })
    })

    it('codex in a turn, one drawn: no field', async () => {
      const { deps, ask } = await inspecting('codex', ONE_LEFT, { sessionTurnState: vi.fn(() => true) })
      expect(await ask()).toEqual({ activity: 'working' })
      expect(deps.backgroundCommands).not.toHaveBeenCalled()
    })

    it('says AGENT_CHANGED when the agent changed while it was counted', async () => {
      const { session, ask } = await inspecting('codex', ONE_LEFT, { backgroundCommands: vi.fn(async () => { session.sessionId = 'another'; return null }) })
      expect(await ask()).toEqual({ error: 'AGENT_CHANGED' })
    })

    describe('a turn that only waits', () => {
      const TRAY = capture('agy', 'idle-background-1.6.3-110x32')
      // What Antigravity's reader says of a tray with one command: busy by it alone.
      const drawn: ScreenReader = async (session, screen) => ({ ...(await readInlineScreen(session, screen))!, background: 1, waits: true })
      const waiting = (over: Partial<ClosingDeps> = {}) =>
        inspecting('agy', TRAY, { readScreen: drawn, sessionTurnState: vi.fn(() => true), waits: vi.fn(() => true), ...over })

      it('waits: working, with the count, from one capture', async () => {
        const { deps, ask } = await waiting()
        expect(await ask()).toEqual({ activity: 'working', background: { count: 1, waits: true } })
        expect(deps.waits).toHaveBeenCalledWith('s1')
        expect(deps.captureTerminal).toHaveBeenCalledTimes(1)
      })

      it('a turn at work: no field', async () => {
        expect(await (await waiting({ waits: vi.fn(() => false) })).ask()).toEqual({ activity: 'working' })
      })

      it('waits, and its screen shows it woke: no field', async () => {
        const { ask } = await waiting({ readScreen: async (session, screen) => ({ ...(await drawn(session, screen))!, waits: undefined }) })
        expect(await ask()).toEqual({ activity: 'working' })
      })

      it('waits, and asks the person: no field', async () => {
        expect(await (await waiting({ openQuestions: { has: vi.fn(() => true) } })).ask()).toEqual({ activity: 'needs_input' })
      })

      it('waits, one drawn: the clean-up skips it', async () => {
        const { deps, ask } = await waiting()
        expect(await ask({ mode: 'idle', background: 'refuse' })).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'working' })
        expect(deps.stopAgent).not.toHaveBeenCalled()
      })

      it('its turn closed, a daemon command in its tray: the count, waiting on nothing', async () => {
        const { deps, ask } = await waiting({ sessionTurnState: vi.fn(() => false), waits: vi.fn(() => false) })
        expect(await ask()).toEqual({ activity: 'working', background: { count: 1 } })
        expect(deps.backgroundCommands).not.toHaveBeenCalled()
      })

      it('nobody knows its turn: no field', async () => {
        const unknown = { sessionTurnState: vi.fn(() => undefined), waits: vi.fn(() => false) }
        expect(await (await waiting(unknown)).ask()).toEqual({ activity: 'working' })
        expect(await (await inspecting('codex', ONE_LEFT, unknown)).ask()).toEqual({ activity: 'unknown' })
      })
    })

    it('idle with a draft in its box: the count stays', async () => {
      const draft = ONE_LEFT.replace('\x1b[2mAsk Codex to do anything\x1b[0m', 'fix the login bug')
      expect(draft).not.toBe(ONE_LEFT)
      expect(await (await inspecting('codex', draft)).ask()).toEqual({ activity: 'draft', background: { count: 1 } })
    })

    it('its turn closed, on a screen it does not know: no field', async () => {
      expect(await (await inspecting('codex', 'no box here')).ask()).toEqual({ activity: 'unknown' })
    })

    it('its turn closed, and it asks the person: no field', async () => {
      expect(await (await inspecting('codex', ONE_LEFT, { openQuestions: { has: vi.fn(() => true) } })).ask()).toEqual({ activity: 'needs_input' })
    })

    // The core knows no turn after its restart, so the screen alone says that one is at work.
    it.each<[string, RegisteredSession['engine'], string]>([
      ['agy, its footer at `esc to cancel`', 'agy', capture('agy', 'idle-background-1.6.3-110x32').replace('? for shortcuts', 'esc to cancel')],
      ['agy, a helper at work', 'agy', capture('agy', 'idle-subagent-1.6.3-110x30')],
      ['codex, its working line', 'codex', capture('codex', 'stop-working-command-0.180.0-80x24')],
      ['claude, its spinner', 'claude', `✻ Pondering… (12s · esc to interrupt)\n\n${CLAUDE_BOX} · 1 shell`],
    ])('after a restart, a screen at work with a command row: no field (%s)', async (_name, engine, screen) => {
      const { ask } = await inspecting(engine, screen, { backgroundCommands: vi.fn(async () => 1) })
      expect(await ask()).toEqual({ activity: 'working' })
    })
  })

  describe('whether the engine\'s own store holds nothing a resume would bring back', () => {
    // The fixtures' store: one user row, under the key `agent:main:plain`.
    const fixtures = join(import.meta.dirname, '..', '..', 'engines', 'openclaw', '__fixtures__')
    let stateDir = ''
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'close-openclaw-'))
      const database = join(stateDir, 'agents', 'main', 'agent')
      mkdirSync(database, { recursive: true })
      fixtureStore(join(database, 'openclaw-agent.sqlite'), readFileSync(join(fixtures, 'schema.sql'), 'utf8'),
        readFileSync(join(fixtures, 'plain.sql'), 'utf8')).close()
    })
    afterEach(() => { closeSqliteHandles(); rmSync(stateDir, { recursive: true, force: true }) })
    const empty = (over: Partial<RegisteredSession>) =>
      setup().close.conversationEmpty!(row({ engine: 'openclaw', openclawStateDir: stateDir, ...over }))

    it('an OpenClaw whose key has no user row holds nothing', async () => {
      expect(await empty({ sessionId: 'agent:main:other' })).toBe(true)
      expect(await empty({ sessionId: 'agent:main:other', processIdentity: { pid: 4321 } as RegisteredSession['processIdentity'] })).toBe(true)
    })

    it('an OpenClaw whose key has one holds a conversation', async () => {
      expect(await empty({ sessionId: 'agent:main:plain' })).toBe(false)
    })

    it('reads a closed OpenClaw by its folder, never by the open files of its pid, which may be another TUI now', async () => {
      // The closed record's pid is now another OpenClaw, whose folder has no store; the record's own conversation is in
      // OpenClaw's default folder.
      const other = mkdtempSync(join(tmpdir(), 'close-openclaw-other-'))
      vi.mocked(nativeOpenFiles).mockImplementation(async pid => pid === 7777 ? [join(other, 'state', 'openclaw.sqlite')] : [])
      const fallback = env.OPENCLAW_STATE_DIR
      env.OPENCLAW_STATE_DIR = stateDir
      try {
        const closed = row({ engine: 'openclaw', sessionId: 'agent:main:plain', processIdentity: { pid: 7777 } as RegisteredSession['processIdentity'] })
        const { close } = setup({ registry: { advertised: vi.fn(() => []), byAgent: vi.fn(() => undefined) } as unknown as ClosingDeps['registry'] })
        expect(await close.conversationEmpty!(closed)).toBe(false)
      } finally {
        env.OPENCLAW_STATE_DIR = fallback
        rmSync(other, { recursive: true, force: true })
      }
    })

    it('says nothing of an OpenClaw with no key, nor of another engine, even beside an empty store', async () => {
      expect(await empty({ sessionId: '' })).toBe(false)
      expect(await empty({ engine: 'claude', sessionId: 'agent:main:other' })).toBe(false)
    })
  })

  describe('the checkpoint around a close', () => {
    it('before: keeps two thousand lines of the pane with the conversation', async () => {
      const { deps, close } = setup()
      await close.checkpoint(row(), 'before')
      expect(deps.terminals.captureRetained).toHaveBeenCalledWith(row(), { historyLines: 2000 })
      expect(deps.sessionCheckpoints.save).toHaveBeenCalledWith(row(), { screen: 'scrollback' })
    })

    it('before, with a pane it cannot read, and after: keeps the conversation without a screen', async () => {
      const failing = setup({ terminals: { captureRetained: vi.fn(async () => ({ state: 'failed', reason: 'gone' })) } as never })
      await failing.close.checkpoint(row(), 'before')
      expect(failing.deps.sessionCheckpoints.save).toHaveBeenCalledWith(row(), { screen: null })
      const after = setup()
      await after.close.checkpoint(row(), 'after')
      expect(after.deps.terminals.captureRetained).not.toHaveBeenCalled()
      expect(after.deps.sessionCheckpoints.save).toHaveBeenCalledWith(row(), { screen: null })
    })
  })

  describe('the cleanup preview', () => {
    it('lists the hidden agents a close would take, as they are now, and counts the rest as kept', async () => {
      const shown = row({ agentId: 'shown' })
      const changing = row({ agentId: 'changing' })
      const quiet = row({ agentId: 'quiet', sessionId: 's2', registeredAt: 1_000 })
      const working = row({ agentId: 'working', sessionId: 's3' })
      const { deps, closing } = setup({}, [shown, changing, quiet, working])
      vi.mocked(deps.cleanupTabs.isHidden).mockImplementation((s) => s.agentId !== 'shown')
      const request = vi.spyOn(closing.closeAgentService, 'request')
        .mockResolvedValueOnce({ error: 'AGENT_CHANGED' })
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ activity: 'working' })
      expect(await closing.cleanupPreview()).toEqual({
        version: 1,
        agents: [
          { agentId: 'quiet', sessionId: 's2', createdAt: new Date(1_000).toISOString(), name: projectDisplayName(quiet), engine: 'claude', activity: 'unknown' },
          { agentId: 'working', sessionId: 's3', createdAt: new Date(0).toISOString(), name: projectDisplayName(working), engine: 'claude', activity: 'working' },
        ],
        kept: 2,
      })
      expect(deps.cleanupTabs.refresh).toHaveBeenCalled()
      expect(request).toHaveBeenCalledWith({ agentId: 'changing', sessionId: 's1', createdAt: new Date(0).toISOString(), mode: 'inspect' })
      expect(request).toHaveBeenCalledTimes(3)
    })

    it('leaves out an agent closed while the preview was reading the others', async () => {
      // An inspect of an agent already closed answers { closed: true }: it has nothing left to close, and once
      // entered the reviewed batch as activity 'unknown'.
      const stopped = row({ agentId: 'stopped' })
      const quiet = row({ agentId: 'quiet', sessionId: 's2' })
      const { deps, closing } = setup({}, [stopped, quiet])
      vi.mocked(deps.cleanupTabs.isHidden).mockReturnValue(true)
      vi.spyOn(closing.closeAgentService, 'request')
        .mockResolvedValueOnce({ closed: true })
        .mockResolvedValueOnce({ activity: 'idle' })
      expect(await closing.cleanupPreview()).toEqual({
        version: 1,
        agents: [{ agentId: 'quiet', sessionId: 's2', createdAt: new Date(0).toISOString(), name: projectDisplayName(quiet), engine: 'claude', activity: 'idle' }],
        kept: 1,
      })
    })

    it('a close asked for while the preview is reading the agent is carried out, not answered with the reading', async () => {
      // The preview inspects every hidden agent; a window's close of one of them arriving meanwhile was
      // once answered with that inspect's `{ activity }`, and the agent left running (e2e/windows.e2e.ts).
      const busy = row({ agentId: 'busy', sessionId: 's9', runtimes: [] })
      const registry = { advertised: vi.fn(() => [busy]), byAgent: vi.fn((id: string) => (id === 'busy' ? busy : undefined)),
        list: vi.fn(() => [busy]), setClosePlan: vi.fn() }
      const { deps, closing } = setup({ registry: registry as unknown as ClosingDeps['registry'] })
      let read!: (screen: string) => void
      vi.mocked(deps.captureTerminal).mockImplementationOnce(() => new Promise<string | null>((resolve) => { read = resolve }))
      const preview = closing.cleanupPreview()
      await vi.waitFor(() => expect(read).toBeTypeOf('function'))
      const close = closing.closeAgentService.request({ agentId: 'busy', sessionId: 's9', createdAt: new Date(0).toISOString(), mode: 'now' })
      read('screen')
      expect((await preview).agents).toEqual([expect.objectContaining({ agentId: 'busy' })])
      expect(await close).toEqual({ closed: true })
      expect(deps.stopAgent).toHaveBeenCalledOnce()
    })
  })
})

describe('agents_cleanup_preview', () => {
  it('answers with the preview once it is read, outside the connection\'s line', async () => {
    let read!: (preview: Record<string, unknown>) => void
    const replies: Array<Record<string, unknown>> = []
    createCloseRequests({ cleanupPreview: () => new Promise((resolve) => { read = resolve }), closeAgentService: () => null }).preview((result) => { replies.push(result) })
    expect(replies).toEqual([])
    read({ version: 1, agents: [], kept: 2 })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ version: 1, agents: [], kept: 2 }]))
  })

  it('says why a preview could not be read: the failure\'s own code and words, or that the tabs were unavailable', async () => {
    const replies: Array<Record<string, unknown>> = []
    const failing = (error: unknown) => createCloseRequests({ cleanupPreview: async () => { throw error }, closeAgentService: () => null }).preview((result) => { replies.push(result) })
    failing(Object.assign(new Error('The desk could not be read.'), { code: 'DESK_UNAVAILABLE' }))
    failing(new Error('offline'))
    failing(undefined)
    await vi.waitFor(() => expect(replies).toHaveLength(3))
    expect(replies).toStrictEqual([
      { error: 'DESK_UNAVAILABLE', detail: 'The desk could not be read.' },
      { error: 'TABS_UNAVAILABLE', detail: 'offline' },
      { error: 'TABS_UNAVAILABLE', detail: 'Could not check open tabs.' },
    ])
    expect(Object.keys(replies[0])).toEqual(['error', 'detail'])
  })
})

describe('agent_close', () => {
  const target = { agentId: 'a1', sessionId: 's1', createdAt: '2026-10-05T07:00:00.000Z' }
  const ask = (service: { request: (...args: never[]) => Promise<Record<string, unknown>> } | null, payload: Record<string, unknown>) => {
    const replies: Array<Record<string, unknown>> = []
    createCloseRequests({ cleanupPreview: async () => ({}), closeAgentService: () => service as never }).close(payload, (result) => { replies.push(result) })
    return replies
  }

  it('asks the close service, in the mode asked for, only when hidden if asked so, and answers once it is done', async () => {
    let done!: (result: Record<string, unknown>) => void
    const request = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { done = resolve }))
    const replies = ask({ request }, { ...target, mode: 'idle', onlyIfHidden: true, requestId: 'r' })
    expect(request).toHaveBeenCalledWith({ ...target, mode: 'idle', onlyIfHidden: true })
    expect(replies).toEqual([])
    done({ closed: true })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ closed: true }]))
    ask({ request: vi.fn(async () => ({})) }, { ...target, mode: 'now', onlyIfHidden: 'yes' })
  })

  // anh Dee, 2026-11-13: an experiment never touches the core. A Change agent close names its switch, which the core once
  // checked for one component's agents; it is a close as any other now, and the core reads nothing of the switch.
  it('closes a close that names a Change agent switch as any close', () => {
    const request = vi.fn(async () => ({}))
    ask({ request }, { ...target, mode: 'now', changeId: 'e'.repeat(32) })
    expect(request).toHaveBeenLastCalledWith({ ...target, mode: 'now' })
  })

  // A client cannot name the cleanup's rule: only CoreApi.agents.closeStarted sets it.
  it('never passes on a background rule a client names', () => {
    const request = vi.fn(async () => ({ closed: true as const }))
    const { close } = createCloseRequests({ cleanupPreview: async () => ({}), closeAgentService: () => ({ request }) as never })
    close({ agentId: 'a1', sessionId: 's1', createdAt: '2026-10-12T08:00:00.000Z', mode: 'idle', background: 'count', pastCeiling: true }, vi.fn())
    expect(request).toHaveBeenCalledWith({ agentId: 'a1', sessionId: 's1', createdAt: '2026-10-12T08:00:00.000Z', mode: 'idle' })
  })

  it('refuses a request it cannot read, and says when the close failed or there is no service to ask', async () => {
    const request = vi.fn(async () => { throw new Error('tmux gone') })
    for (const wrong of [{ ...target, mode: 'later' }, { ...target, mode: 3 }, { ...target, createdAt: 7, mode: 'now' }, { ...target, sessionId: null, mode: 'now' }, { mode: 'now' }]) {
      expect(ask({ request }, wrong)).toStrictEqual([{ error: 'INVALID_CLOSE_REQUEST' }])
    }
    expect(request).not.toHaveBeenCalled()
    const failed = ask({ request }, { ...target, mode: 'cancel' })
    await vi.waitFor(() => expect(failed).toStrictEqual([{ error: 'CLOSE_FAILED' }]))
    expect(ask(null, { ...target, mode: 'now' })).toStrictEqual([{ error: 'UNSUPPORTED' }])
  })
})
