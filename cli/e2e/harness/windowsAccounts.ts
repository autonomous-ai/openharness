/**
 * A daemon on Windows whose person is signed in to both engines (accountsWindows.e2e.ts, accountSwitchWindows.e2e.ts): the
 * sealed one of windowsDaemon.ts, with the fake engines behind npm's own shim, and a client of it.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { WebSocket } from 'ws'
import { openLocalWs } from '../../src/lib/localTransport.js'
import { LocalClient } from './client.js'
import { CLI_ROOT, fakeEngineShim } from './daemon.js'
import { sealedPath, startWindowsDaemon, type WindowsDaemon } from './windowsDaemon.js'

type Engine = 'claude' | 'codex'
const ENGINES = ['claude', 'codex'] as const
const SESSION = new URL('./windowsSession.mjs', import.meta.url).href
/** Where npm puts each engine's script, beside its shim: the daemon knows an engine's process by it. */
const SCRIPT = { claude: 'node_modules\\@anthropic-ai\\claude-code\\cli.js', codex: 'node_modules\\@openai\\codex\\bin\\codex.js' }

/** [source] as npm installs an engine's [script] in [dir], behind its shim [name].cmd. */
export function npmEngine(dir: string, name: string, script: string, source: string): void {
  // The node beside a shim is the one it runs: the account's own folders stay off the daemon's search path.
  if (!existsSync(join(dir, 'node.exe'))) copyFileSync(process.execPath, join(dir, 'node.exe'))
  const shim = readFileSync(join(CLI_ROOT, 'src', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8')
  writeFileSync(join(dir, `${name}.cmd`), shim.replace(SCRIPT.codex, script))
  mkdirSync(dirname(join(dir, script)), { recursive: true })
  writeFileSync(join(dir, script), source)
}

export interface WindowsAccounts {
  d: WindowsDaemon
  client: LocalClient
  /** A client of the daemon's next core, in place of this one's. */
  reconnect(): Promise<LocalClient>
  /** Beside the daemon's root: the engines as npm installs them, the node their shims run, and the watch's files. */
  dir: string
  /** The person's home: where System default is. */
  profile: string
  close(): Promise<void>
}

/** [signedIn]: whom System default of each engine is signed in as (fakeEngineAccounts.mjs). [agents]: agents run, so their
 *  conversations are told (windowsSession.mjs), and the daemon sets its hooks up, in the sealed profile. */
export async function startWindowsAccounts(signedIn: (engine: Engine) => unknown, { agents = false } = {}): Promise<WindowsAccounts> {
  const dir = mkdtempSync(join(tmpdir(), 'harness-accounts-win-'))
  let profile = '', d: WindowsDaemon | undefined, client: LocalClient | undefined
  const close = async (): Promise<void> => {
    client?.close()
    await d?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  try {
    d = await startWindowsDaemon({
      env: {
        CLAUDE_PATH: join(dir, 'claude.cmd'), CODEX_PATH: join(dir, 'codex.cmd'), PATH: `${dir};${sealedPath(process.env.SystemRoot!)}`,
        ...(agents ? { DISABLE_HOOK_INSTALL: 'false' } : {}),
      },
      prepare: (folders) => {
        profile = folders.profile
        const root = dirname(profile)
        for (const engine of ENGINES) {
          npmEngine(dir, engine, SCRIPT[engine], fakeEngineShim(engine, {
            port: 0, dataDir: root, claudeProjectsDir: join(profile, '.claude', 'projects'), codexHome: join(profile, '.codex'), root, hookLog: join(root, 'hooks.log'), accounts: {}, submissionGate: true,
          }) + (agents ? `import(${JSON.stringify(SESSION)}).then((m) => m.tellSession(${JSON.stringify(engine)}, ${JSON.stringify(join(profile, `.${engine}`))}))\n` : ''))
          mkdirSync(join(profile, `.${engine}`), { recursive: true })
          // Hidden, as Claude Code's own sign-in is: an added account's setup brings the folder's other files (#5844).
          writeFileSync(join(profile, `.${engine}`, '.fake-account.json'), JSON.stringify(signedIn(engine)))
        }
      },
    })
    const { root, dataDir, port } = d, machineId = readFileSync(join(root, 'computer-id'), 'utf8').trim()
    const reconnect = async (): Promise<LocalClient> => {
      client?.close()
      return client = await LocalClient.over(openLocalWs(dataDir, port, (url, headers) => new WebSocket(url, { headers })), machineId)
    }
    return { d, client: await reconnect(), reconnect, dir, profile, close }
  } catch (error) {
    await close()
    throw error
  }
}
