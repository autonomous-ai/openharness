/**
 * A harness brought back in another home of its engine on Windows, for Claude Code and Codex (#5661): what
 * restartHome.e2e.ts proves in tmux, on the real terminal host and with no shell between the pane and its engine. There a
 * home's variable goes with the pane, and the shell the pane becomes is given values over the engine's own
 * (src/lib/windows/engineStart.ts).
 *
 * The daemon is windowsDaemon.ts's, sealed and signed out, with Claude Code's and Codex's hooks on. Its engines are the fake
 * ones behind npm's own launchers, as a person's are installed, with a Node of their own beside them: the daemon's PATH has
 * none. Everything is in folders this makes and removes.
 *
 * Run by hand, on a Windows 11 computer:
 *   cd cli; $env:E2E_BUNDLE = '1'; $env:HARNESS_PTY_BIN = '<the folder of an installed release>\harness-pty.exe'
 *   npx vitest run --config vitest.e2e.windows-home.config.ts --reporter=verbose
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe } from 'vitest'
import { WebSocket } from 'ws'
import { daemonPipeNow, openLocalWs } from '../src/lib/localTransport.js'
import { PtyHostClient, type PtyHostDiscovery } from '../src/lib/ptyHost/client.js'
import { listDiscoveries, readInstanceDiscovery } from '../src/lib/ptyHost/launch.js'
import type { PtyOp } from '../src/lib/ptyHost/protocol.js'
import { pipeRequest } from '../src/lib/windows/pipeClient.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT } from './harness/daemon.js'
import { homeRestartCases, type HomeBed, type NotedEngineConfig } from './harness/homeRestartCheck.js'
import type { HomeEngine } from './harness/movedHomes.js'
import { startWindowsDaemon, type WindowsDaemon } from './harness/windowsDaemon.js'

const ENGINES: HomeEngine[] = ['claude', 'codex']
/** A signed-out daemon serves under its computer's id. */
const COMPUTER_ID = 'e2e-computer-0000-0000-000000000001'
/** Where npm puts each engine's program, which is also how the daemon knows its process (src/lib/processTable.ts). */
const PROGRAM = {
  claude: ['node_modules', '@anthropic-ai', 'claude-code', 'cli.js'],
  codex: ['node_modules', '@openai', 'codex', 'bin', 'codex.js'],
} as const
const ENGINE_MODULE = pathToFileURL(fileURLToPath(new URL('./harness/fakeEngineWindows.mjs', import.meta.url))).href

/** The fake engines as npm installs the real ones, in [bin]: `claude.cmd` and `codex.cmd`, each on the `node.exe` beside it. */
function installEngines(bin: string, configFile: string): void {
  mkdirSync(bin, { recursive: true })
  // A copy, not a link: a linked file that runs, as this very Node does, cannot be removed.
  copyFileSync(process.execPath, join(bin, 'node.exe'))
  const launcher = readFileSync(join(CLI_ROOT, 'src', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8')
  for (const engine of ENGINES) {
    const program = join(bin, ...PROGRAM[engine])
    mkdirSync(dirname(program), { recursive: true })
    writeFileSync(program, `import(${JSON.stringify(ENGINE_MODULE)}).then((fake) => fake.startEngine(${JSON.stringify(engine)}, ${JSON.stringify(configFile)}))\n`)
    writeFileSync(join(bin, `${engine}.cmd`), launcher.replace(PROGRAM.codex.join('\\'), PROGRAM[engine].join('\\')))
  }
}

async function ask<O extends PtyOp>(discovery: PtyHostDiscovery | null, op: O) {
  if (!discovery) throw new Error('the terminal host is not running')
  const client = await PtyHostClient.connect(discovery)
  if (!client || 'incompatible' in client) throw new Error(`the terminal host does not answer: ${client ? client.incompatible : 'nothing listens'}`)
  try {
    const answer = await client.call(op)
    if (answer.state !== 'ok') throw new Error(`the terminal host's ${op.op}: ${answer.reason}`)
    return answer.value
  } finally { client.close() }
}

async function windowsBed(): Promise<HomeBed> {
  const own = mkdtempSync(join(tmpdir(), 'rh-'))
  // Twice a second for ten seconds: a program Windows still holds a moment after its end.
  const discard = (): void => rmSync(own, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  const bin = join(own, 'bin'), configFile = join(own, 'engine.json'), projects = join(own, 'w')
  let config!: NotedEngineConfig
  let daemon: WindowsDaemon | undefined
  const clients: LocalClient[] = []
  const close = async (): Promise<void> => {
    for (const client of clients) client.close()
    try { await daemon?.close() } finally { discard() }
  }
  try {
    installEngines(bin, configFile)
    daemon = await startWindowsDaemon({
      env: {
        DISABLE_HOOK_INSTALL: 'false', HOOK_INSTALL_ENGINES: ENGINES.join(','),
        CLAUDE_PATH: join(bin, 'claude.cmd'), CODEX_PATH: join(bin, 'codex.cmd'),
        ADAPTER_COMPUTER_ID: COMPUTER_ID, CABLE_DISABLE: 'true',
      },
      prepare: ({ profile }) => {
        const root = dirname(profile)
        config = {
          port: 0, root, dataDir: join(profile, '.harness', 'data'), claudeProjectsDir: join(profile, '.claude', 'projects'),
          codexHome: join(profile, '.codex'), hookLog: join(root, 'fake-engine-hooks.log'),
          starts: join(root, 'engine-starts'), homes: join(profile, 'made-up-homes'),
        }
        mkdirSync(config.homes)
        writeFileSync(configFile, JSON.stringify(config))
      },
    })
    const { dataDir, port, env, log } = daemon
    const connect = async (tool: boolean): Promise<LocalClient> => {
      const client = await LocalClient.over(openLocalWs(dataDir, port, (url, headers) => new WebSocket(url, { headers })), COMPUTER_ID, { tool })
      clients.push(client)
      return client
    }
    // HARNESS_PANE is `<instance>:<pane>` (pty/src/panes.rs `child_env`).
    const inPane = <O extends PtyOp>(pane: string, op: (id: string) => O) => {
      const [instance, id] = pane.split(/:(?=%)/)
      return ask(readInstanceDiscovery(env.HARNESS_PTY_DIR!, instance), op(id))
    }
    const capture = (pane: string) => ({ op: 'capture', pane, visible: false, historyLines: 100, ansi: false }) as const
    return {
      config, projects, log, close,
      window: await connect(false), tool: await connect(true),
      defaultHome: (engine) => engine === 'codex'
        ? { home: null, files: config.codexHome, settings: config.codexHome, trust: join(config.codexHome, 'config.toml') }
        : { home: null, files: dirname(config.claudeProjectsDir), settings: dirname(config.claudeProjectsDir), trust: join(dirname(config.homes), '.claude.json') },
      status: async () => {
        const pipe = daemonPipeNow(dataDir, port)
        if (!pipe) throw new Error('the daemon has no pipe')
        return JSON.parse((await pipeRequest(pipe, { method: 'GET', path: '/api/status' })).body)
      },
      screen: async (pane) => (await inPane(pane, capture)).text,
      screens: async () => {
        const shown: string[] = []
        for (const host of listDiscoveries(env.HARNESS_PTY_DIR!)) {
          for (const { pane, dead } of (await ask(host, { op: 'inventory' })).panes) {
            shown.push(`-- ${host.instance}:${pane}${dead ? ' (ended)' : ''}`, (await ask(host, capture(pane))).text.trimEnd())
          }
        }
        return shown.join('\n') || 'none'
      },
      type: async (pane, text) => { await inPane(pane, (id) => ({ op: 'write', pane: id, data: Buffer.from(text).toString('base64') })) },
      shellLine: (b) => `Write-Output ('dialog=[' + $env:CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG + '] of-b=[' + @(Get-ChildItem Env: | Where-Object { $_.Value -like '*${b}*' }).Count + ']')`,
    }
  } catch (error) {
    if (daemon) console.log(`==== daemon log\n${daemon.log().split(/\r?\n/).slice(-200).join('\n')}`)
    const closing = await close().then(() => null, (failure: unknown) => failure)
    throw closing ? new AggregateError([error, closing], `${String(error)}\nand closing failed: ${String(closing)}`) : error
  }
}

describe.runIf(process.platform === 'win32').each(ENGINES)('%s on Windows: a harness brought back in another home', (engine) => {
  let bed: HomeBed | undefined
  beforeAll(async () => { bed = await windowsBed() })
  afterAll(async () => { await bed?.close() })
  homeRestartCases(engine, () => bed!)
})
