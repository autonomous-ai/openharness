import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { backgroundCommands } from '../../lib/backgroundCommands.js'
import { MoveGate } from '../../lib/hostMove/gate.js'
import type { ProcessRow } from '../../lib/processTable.js'
import type { ProcessIdentity, RegisteredSession } from '../../lib/registry.js'
import type { RestartAgentDeps } from '../../lib/restartAgent.js'
import type { RestartTarget } from '../../lib/terminalBackend.js'
import { readInlineScreen } from '../../testing/inlineScreen.js'
import { createAgentClosing, type ClosingDeps } from './close.js'
import { createHomeRestart, type HomeRestartDeps } from './restartHome.js'

/**
 * A restart into another home asks about `backgroundCommands` alone (#6127). `inspect`'s other field, `background`, is for
 * the windows' word: a restart that read it would refuse every Codex with a dev server, whose switch asks nobody first,
 * and one that read the screen's count for every engine would end a Claude Code's commands unasked.
 */
const NEW: ProcessIdentity = { pid: 7002, startMarker: 'new', executable: '/fixture/engine' }
vi.mock('../../lib/paneEngineProcess.js', async (original) => ({ ...await original<object>(),
  lookupPaneEngineProcess: async () => ({ ok: true, identity: NEW }), resolvePaneEngineProcess: async () => NEW }))

const OLD: ProcessIdentity = { pid: 7001, startMarker: 'old', executable: '/fixture/engine' }
const PANE = { backend: 'tmux' as const, paneId: '%70' }
const ID = '0199a213-81c0-7800-8aa1-bbab2a035a53', TEXT = '{"type":"user"}\n'
const PLACE = { claude: join('projects', '-work', `${ID}.jsonl`), codex: join('sessions', '2026', '12', '24', `rollout-2026-12-24T10-00-00-${ID}.jsonl`) }

let root = ''
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'restart-background-')))
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

/** An idle agent of [engine] on [screen], its processes in [table], asked into another home with no `endBackground`. */
async function restarted(engine: 'claude' | 'codex', screen: string, table: ProcessRow[]) {
  const [a, b] = ['a', 'b'].map((name) => {
    const home = join(root, name), file = join(home, PLACE[engine])
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, TEXT)
    return home
  })
  const homeOf = engine === 'codex' ? 'codexHome' : 'claudeHome'
  let row = { agentId: 'agent-1', sessionId: ID, engine, cwd: root, registeredAt: 0, permissionMode: 'auto', launch: { state: 'ready' },
    runtimes: [PANE], processIdentity: OLD, [homeOf]: a, transcriptPath: join(a, PLACE[engine]) } as unknown as RegisteredSession
  const registry = {
    byAgent: () => row,
    beginHomeRestart: async (_id: string, nativeToken: string, home: { home: string | null; transcriptPath: string }) =>
      structuredClone(row = { ...row, processIdentity: null, launch: { state: 'starting', nativeToken, home } } as unknown as RegisteredSession),
    confirmLaunch: async (_id: string, { processIdentity, home }: { processIdentity: ProcessIdentity; home: { home: string | null; transcriptPath: string } }) => {
      row = { ...row, processIdentity, launch: { state: 'ready' }, [homeOf]: home.home, transcriptPath: home.transcriptPath }
      return { state: 'confirmed', entry: structuredClone(row) }
    },
  }
  const { idle, closeAgentService } = createAgentClosing({
    readScreen: readInlineScreen, captureTerminal: async () => screen, registry: registry as unknown as ClosingDeps['registry'],
    // A table in the shape macOS and Linux give, wherever this runs.
    backgroundCommands: (s) => backgroundCommands(s, { platform: 'darwin', rows: async () => table }),
    watcher: { pollSession: async () => {} } as unknown as ClosingDeps['watcher'], sessionTurnState: () => false, openQuestions: { has: () => false },
    cleanupTabs: {} as ClosingDeps['cleanupTabs'], terminals: {} as ClosingDeps['terminals'], sessionCheckpoints: {} as ClosingDeps['sessionCheckpoints'],
    stopAgent: async () => {}, announceSession: () => {}, engineReady: async () => {},
  })
  const terminate = vi.fn<RestartAgentDeps['terminate']>(async () => 'terminated')
  const launch = (home: string) => ({ token: `launch ${home}`, current: () => true,
    environment: { HOME: root, [engine === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']: home } }) as unknown as NativeLaunch
  const { run } = createHomeRestart({
    registry, idle, gate: new MoveGate(),
    native: async (_engine: string, session: RegisteredSession) => ({ ok: true, launch: launch(session[homeOf]!) }),
    relaunchOverrides: async (_row: unknown, _source: unknown, _current: unknown, native: NativeLaunch) => ({ ok: true, overrides: { env: {}, native } }),
    downgradedPermission: async () => ({ bypassPermission: false, permissionMode: 'auto' }), liveBypassPermission: async () => false,
    syncProfileHome: async () => [],
    paneSwapDeps: (): RestartAgentDeps => ({ holdOpen: async () => ({ ok: true }), terminate, respawn: async () => ({ ok: true }),
      waitForProcess: async () => NEW, engineEnded: async () => false, buildArgv: () => [], log: () => {} }),
    agentReconciler: { holdRoute: () => () => {} }, inputUnderWay: () => false, checkpoints: { dropHome: async () => {} },
    attachSession: async () => {}, announceSession: () => {}, refreshGridAssignment: () => {}, startAgain: () => {}, retainExitedSession: async () => {},
  } as unknown as HomeRestartDeps)
  const place = { backend: { releaseHold: async () => {} }, runtime: PANE } as unknown as RestartTarget
  const reply = await run(row, place, { home: b, sessionId: ID, transcriptBytes: Buffer.byteLength(TEXT) }, () => true)
  closeAgentService.dispose()
  return { reply, terminate, home: () => row[homeOf], a, b }
}

const ENGINE: ProcessRow = { ...OLD, parentPid: 1, args: '/fixture/engine' }

it('restarts an idle Codex with two commands running, asked about none', async () => {
  const screen = readFileSync(new URL('../../engines/codex/__fixtures__/stop-interrupted-earlier-left-0.180.0-80x24.txt', import.meta.url), 'utf8')
  const { reply, terminate, home, b } = await restarted('codex', screen, [ENGINE])
  expect(reply).toMatchObject({ ok: true, resumed: true })
  expect(terminate).toHaveBeenCalledOnce()
  expect(home()).toBe(b)
})

it('refuses an idle Claude Code with two commands running that nobody said may end, and stops nothing', async () => {
  const shell = (pid: number): ProcessRow => ({ pid, parentPid: OLD.pid, startMarker: `${pid}`, executable: '/bin/zsh',
    args: "/bin/zsh -c source '/config/shell-snapshots/snapshot-zsh-1.sh' 2>/dev/null || true && eval 'sleep 40' < /dev/null && pwd -P >| /tmp/cwd" })
  const rule = '─'.repeat(60)
  const { reply, terminate, home, a } = await restarted('claude', `${rule}\n❯ \n${rule}\n  ? for shortcuts · 2 shells`, [ENGINE, shell(7003), shell(7004)])
  expect(reply).toMatchObject({ ok: false, error: 'SESSION_NOT_IDLE', reason: 'background' })
  expect(terminate).not.toHaveBeenCalled()
  expect(home()).toBe(a)
})
