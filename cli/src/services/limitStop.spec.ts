import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTurnHooks, STOP_HOOK_GRACE_MS } from '../core/turns/turnHooks.js'
import { createEventFunnel } from '../core/turns/funnel.js'
import { createRecaps as createCoreRecaps } from '../core/turns/recaps.js'
import { createSessionNormalizers } from '../core/transcripts/normalizers.js'
import { createIngest } from '../core/transcripts/ingest.js'
import { live as claudeLive } from '../engines/claude/live.js'
import { lastTurnTextFromRawLines } from '../engines/claude/normalize.js'
import { live as codexLive } from '../engines/codex/live.js'
import { lastCodexTurnText } from '../engines/codex/normalizer.js'
import { DONE_QUIET_MS } from '../lib/agentNotifications.js'
import type { RegisteredSession } from '../lib/registry.js'
import { fakeCore } from '../testing/fakeCore.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { noOtherStreams } from '../testing/otherStreams.js'
import { createRecaps } from './recaps.js'

/**
 * A turn refused at its account's usage limit (#5766), from the engine's own lines and hook to what the apps and the dial
 * are told: the real parser, turn hooks, funnel and recaps, in the order the Mac app showed.
 */
type Json = Record<string, any>
const LIMIT = "You've hit your 5-hour limit · resets 4:55am (UTC)"
const CODEX_LIMIT = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:51 AM.'

const iso = (): string => new Date(Date.now()).toISOString()
const claude = {
  prompt: () => JSON.stringify({ type: 'user', timestamp: iso(), message: { role: 'user', content: 'Build the page' } }),
  says: (text: string, stop_reason = 'end_turn') => JSON.stringify({ type: 'assistant', timestamp: iso(),
    message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason } }),
  works: () => JSON.stringify({ type: 'assistant', timestamp: iso(), message: { role: 'assistant', stop_reason: 'tool_use',
    content: [{ type: 'text', text: 'Looking at the page.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/work/app/a' } }] } }),
  worked: () => JSON.stringify({ type: 'user', timestamp: iso(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
  /** The refusal, as Claude Code 2.1.351 writes it. */
  refused: (text = LIMIT, error = 'rate_limit') => JSON.stringify({ type: 'assistant', timestamp: iso(), error, isApiErrorMessage: true,
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence', stop_sequence: '' } }),
}
const codex = (payload: Json) => JSON.stringify({ type: 'event_msg', timestamp: iso(), payload })

const dirs: string[] = []
function rig(engine: 'claude' | 'codex') {
  const session = { agentId: 'a1', sessionId: 's1', engine, active: true, cwd: '/work/app' } as RegisteredSession
  const lines: string[] = []
  const said: Json[] = []
  const dataDir = mkdtempSync(join(tmpdir(), 'limit-stop-'))
  dirs.push(dataDir)
  const service = createRecaps(fakeCore({ dataDir,
    transcripts: { lastTurn: vi.fn(async () => engine === 'claude' ? lastTurnTextFromRawLines(lines) : lastCodexTurnText(lines)) as never },
    clients: { turnCard: (frame) => { said.push({ to: 'dial', ...frame }) }, turnSummary: (frame) => { said.push({ to: 'apps', ...frame }) } },
  }), { recapForce: false, recapWithoutDevice: () => true })
  const bySession = (id: string) => id === 's1' ? session : undefined
  const normalizers = createSessionNormalizers(noOtherStreams(), { held: () => false, closed: () => {}, forget: () => {} })
  const recaps = createCoreRecaps({ port: () => service.port, turnActivity: { snapshot: () => undefined },
    clients: { hasActiveCommander: () => true }, deviceIsWatching: () => true, cableWatchingLocal: () => true, remoteApp: () => true,
    bySession, resolve: bySession, stopped: () => null, live: () => [session], sessionTurnOpen: () => false,
    orchestratorRoleOf: () => null, turnRunning: () => false })
  const funnel = createEventFunnel({ agentIdFor: () => 'a1', clients: {
    send: (frame) => { said.push({ to: 'apps', ...frame }) }, sendCommander: (frame) => { said.push({ to: 'dial', ...frame }) } } })
  funnel.arm({ bySession, tokenUsage: { changed: () => {} }, agentIdFor: () => 'a1', turnActivity: { observe: () => {}, snapshot: () => undefined },
    isSubagentSession: () => false, clients: { send: (frame) => { said.push({ to: 'apps', ...frame }) } }, search: null, turnStartedAt: new Map(),
    input: { onTurnStarted: () => {}, onTurnEnded: () => {} } as never, deviceInput: { onTurnStarted: () => {}, onTurnEnded: () => {} } as never,
    submission: inlineSubmission, device: () => undefined, startHeartbeat: () => {},
    questionWatcher: { start: () => {}, noteTurnStart: () => {}, linger: () => {} } as never, mirror: recaps.mirror })
  const hooks = createTurnHooks({ resolve: bySession, normalizers, others: noOtherStreams() as never, emit: funnel.emit, drain: async () => {},
    announceTurnAborted: funnel.announceTurnAborted, armAgyIdleWatch: () => {}, clearAgyIdleWatch: () => {}, mirror: recaps.mirror,
    turnActivity: { withdraw: () => {} }, tell: () => {}, awaitDialog: () => {} })
  const ingest = createIngest({ liveFor: (name) => name === 'claude' ? claudeLive : codexLive, has: () => true, bySession,
    tokenUsage: { changed: () => {} }, device: () => undefined, runtimeProfiles: { ingest: () => {}, evidence: () => {} } as never, normalizers,
    announceTurnAborted: funnel.announceTurnAborted, emit: hooks.transcript, attachSession: async () => true,
    setIdentityHold: () => false, announceSession: () => {} })
  const watcher = new EventEmitter()
  ingest.wireWatcher(watcher as never)
  const write = (...more: string[]): void => {
    for (const text of more) { lines.push(text); watcher.emit('line', { sessionId: 's1', engine, text }) }
  }
  /** What the apps hear of the turn's end and the limit, in order: the phone and every Desktop of the account read these. */
  const apps = () => said.filter(({ to, type }) => to === 'apps' && (type === 'turn_ended' || type === 'turn_summary'))
  return { said, hooks, write, apps,
    prompt: () => { hooks.onPromptHook('s1', Date.now()) },
    ask: () => { recaps.question('asked', 's1', 'q1'); said.push({ to: 'apps', type: 'asked' }) },
    answer: () => { recaps.question('answered', 's1', 'q1') },
    /** The alert the Desktop raises for this turn's end (desktop/lib/state/app_state.dart `turn_summary`). */
    finished: () => apps().filter(({ type, payload }) => type === 'turn_summary' && payload.notification?.kind === 'done'),
    /** How loudly the phone is told the end (mobile/lib/notify/done_notice.dart): `silent` files nothing, none its own rule. */
    tiers: () => apps().filter(({ type }) => type === 'turn_summary').map(({ payload }) => payload.tier),
    summaries: () => said.filter(({ to, payload }) => to === 'dial' && payload?.kind === 'summary').map(({ payload }) => payload),
    errors: () => said.filter(({ to, payload }) => to === 'dial' && payload?.kind === 'error').map(({ payload }) => payload) }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** Past the Stop's grace, the quiet window, and the phone's wait for a tier. */
const settled = () => pass(STOP_HOOK_GRACE_MS * 2 + DONE_QUIET_MS + 5_000)

/** A Claude Code turn at work that its account's limit refuses: the line, then its StopFailure. */
async function refusedMidWork(run: ReturnType<typeof rig>) {
  run.prompt()
  run.write(claude.prompt(), claude.works(), claude.worked())
  await pass(10_000)
  run.write(claude.refused())
  await pass(50)
  run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'rate_limit', firedAt: Date.now() })
}
/** The summary card the dial makes its limit row, ring, counts and Reply from (services/devices.ts quotaMarked): one that
 *  any turn's end has. A silent or sub-agent's one would take them away. */
const NEWS_CARD = { kind: 'summary', tier: 'alert', notification: { kind: 'done', id: expect.any(String) } }

describe('a turn refused at its usage limit (#5766)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-19T03:00:00Z')); vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

  describe('Claude Code', () => {
    it('with no menu: the apps are told no Finished, and the phone a silent end', async () => {
      const run = rig('claude')
      await refusedMidWork(run)
      await settled()
      expect(run.finished()).toEqual([])
      expect(run.tiers()).toEqual(['silent'])
    })

    it('its StopFailure before its line is read, or with none read in the grace: no Finished either', async () => {
      for (const read of [true, false]) {
        const run = rig('claude')
        run.prompt()
        run.write(claude.prompt(), claude.works(), claude.worked())
        run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'rate_limit', firedAt: Date.now() })
        await pass(200)
        if (read) run.write(claude.refused())
        await settled()
        expect(run.apps().filter(({ type }) => type === 'turn_ended')).toHaveLength(1)
        expect(run.finished()).toEqual([])
        expect(run.tiers()).toEqual(['silent'])
      }
    })

    it('with its menu answered within the quiet window, or drawn after it: no Finished', async () => {
      for (const [asked, answered] of [[300, 900], [DONE_QUIET_MS + 500, 0]]) {
        const run = rig('claude')
        await refusedMidWork(run)
        await pass(asked)
        run.ask()
        if (answered) { await pass(answered - asked); run.answer() }
        await settled()
        expect(run.finished()).toEqual([])
      }
    })

    it('with its menu up as the end is decided: no Finished, as today', async () => {
      const run = rig('claude')
      await refusedMidWork(run)
      await pass(300)
      run.ask()
      await settled()
      expect(run.finished()).toEqual([])
      expect(run.tiers()).toEqual(['silent'])
      expect(run.summaries()).toEqual([expect.objectContaining({ subagent: true, notNews: 'question' })])
    })

    it("the dial's card of it stays any turn end's, with its words, its tier and its notification", async () => {
      const run = rig('claude')
      await refusedMidWork(run)
      await settled()
      expect(run.summaries()).toEqual([expect.objectContaining({ ...NEWS_CARD, text: expect.stringContaining('5-hour limit') })])
      expect(run.summaries()[0]).not.toHaveProperty('subagent')
      expect(run.summaries()[0]).not.toHaveProperty('notNews')
      expect(run.errors()).toEqual([])
    })

    it("the agent's next turn is told as any", async () => {
      const run = rig('claude')
      await refusedMidWork(run)
      await settled()
      run.prompt()
      run.write(claude.prompt(), claude.says('The page is built.'))
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: Date.now() })
      await settled()
      expect(run.finished()).toHaveLength(1)
      expect(run.tiers()).toEqual(['silent', 'alert'])
    })
  })

  describe('Codex', () => {
    const begin = (run: ReturnType<typeof rig>) => run.write(codex({ type: 'task_started', turn_id: 't1' }), codex({ type: 'user_message', message: 'Build the page' }))
    const refused = (message = CODEX_LIMIT) => codex({ type: 'task_complete', turn_id: 't1', last_agent_message: null, error: { message } })

    it('after words with no phase, or its answer: its failed card, and no Finished', async () => {
      for (const phase of [{}, { phase: 'final_answer' }]) {
        const run = rig('codex')
        begin(run)
        run.write(codex({ type: 'agent_message', message: 'Looking at the page.', ...phase }), refused())
        await settled()
        expect(run.errors()).toHaveLength(1)
        expect(run.finished()).toEqual([])
        expect(run.tiers()).toEqual(['silent'])
        // The dial's card of it stays any turn end's.
        expect(run.summaries()).toEqual([expect.objectContaining(NEWS_CARD)])
      }
    })

    it('after its commentary alone, which makes no recap: the phone is told a silent end, not left to its own rule', async () => {
      const run = rig('codex')
      begin(run)
      run.write(codex({ type: 'agent_message', message: 'Looking at the page.', phase: 'commentary' }), refused())
      await settled()
      expect(run.errors()).toHaveLength(1)
      expect(run.finished()).toEqual([])
      expect(run.tiers()).toEqual(['silent'])
      expect(run.summaries()).toEqual([])
    })

    it('another failure, and an answer that quotes the limit, are told as today', async () => {
      const failed = rig('codex')
      begin(failed)
      failed.write(codex({ type: 'agent_message', message: 'Looking at the page.' }), refused('stream disconnected before completion'))
      await settled()
      expect(failed.finished()).toHaveLength(1)
      const quoted = rig('codex')
      begin(quoted)
      quoted.write(codex({ type: 'agent_message', message: CODEX_LIMIT, phase: 'final_answer' }), codex({ type: 'task_complete', turn_id: 't1', last_agent_message: CODEX_LIMIT }))
      await settled()
      expect(quoted.finished()).toHaveLength(1)
    })
  })

  it('an ordinary finish, and an answer that quotes the limit sentence, alert as today', async () => {
    for (const answer of ['The page is built.', LIMIT]) {
      const run = rig('claude')
      run.prompt()
      run.write(claude.prompt(), claude.says(answer))
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: Date.now() })
      await settled()
      expect(run.finished()).toHaveLength(1)
      expect(run.tiers()).toEqual(['alert'])
      expect(run.summaries()).toEqual([expect.objectContaining(NEWS_CARD)])
    }
  })

  it('another failure is its card and an aborted end, as today', async () => {
    const run = rig('claude')
    run.prompt()
    run.write(claude.prompt(), claude.works(), claude.worked(), claude.refused('API Error: Overloaded', 'server_error'))
    run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'server_error', firedAt: Date.now() })
    await settled()
    expect(run.errors()).toEqual([{ kind: 'error', text: 'API overloaded or down' }])
    expect(run.apps().map(({ type, payload }) => [type, payload.aborted])).toEqual([['turn_ended', true]])
  })
})
