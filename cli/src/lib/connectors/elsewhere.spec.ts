import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import { recordRunning } from '../../testing/engineRunRecord.js'
import type { StartEngine } from '../engineCommand.js'
import { setProcessTableSource } from '../processTable.js'
import {
  claudeConnectors, codexPluginPages, codexPlugins, connectVia, disconnectVia, elsewhere, engineBinary, type ElsewhereDeps, type Run, type Via,
} from './elsewhere.js'
import { ICONS } from './generated/icons.js'
import { ConnectorError } from './store.js'

interface Started { words: string; options: Parameters<StartEngine>[0]; end(code: number, stdout?: string): void }
/** What the default run starts: commands there is no process of, each running until the test ends it. */
const engine = vi.hoisted(() => ({ started: [] as Started[], onStart: (_command: Started): void => {} }))
vi.mock('../engineProcess.js', () => ({
  startEngine: ((options) => {
    let resolve!: (code: number | null) => void
    const ended = new Promise<number | null>((done) => { resolve = done })
    const command: Started = {
      words: options.args.join(' '), options,
      end: (code, stdout = '') => {
        if (stdout) writeSync(Number(options.stdout), stdout)
        resolve(code)
      },
    }
    engine.started.push(command)
    engine.onStart(command)
    return { child: {} as ReturnType<StartEngine>['child'], pid: process.pid, ended }
  }) satisfies StartEngine,
}))
/** The real record's wait for a turn, with no real waiting. */
const turn = vi.hoisted(() => ({ waited: 0, onWait: async (): Promise<void> => {} }))
vi.mock('../engineRuns.js', async (original) => {
  const real = await original<typeof import('../engineRuns.js')>()
  return {
    ...real,
    engineRuns: (dataDir: string, log?: (line: string) => void) => real.engineRuns(dataDir, log, {
      now: () => Date.now() + turn.waited,
      sleep: async (ms) => { turn.waited += ms; await turn.onWait() },
    }),
  }
})

/** `claude mcp list` as Claude Code 2.1 prints it. */
const CLAUDE_LIST = [
  'Checking MCP server health…',
  '',
  'linear: harness mcp-shim linear - ✔ Connected',
  'claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ✔ Connected',
  'claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ! Needs authentication',
  'claude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✗ Failed to connect',
].join('\n')

const CODEX_LIST = JSON.stringify({
  installed: [
    { pluginId: 'gmail@openai-curated-remote', installed: true, source: { source: 'remote', id: 'plugin_connector_1p_gmail' } },
    { pluginId: 'pdf@openai-primary-runtime', installed: true },
    { pluginId: 'google-drive@openai-curated-remote', installed: false },
    { pluginId: 'sharepoint@openai-curated-remote', installed: true },
  ],
  available: [],
})

/** Every test's but the Windows ones: there `claude` is asked what it is first. */
const platform: NodeJS.Platform = 'linux'

// What an engine last held is shown while its turn is not had: nothing of the test before's.
beforeEach(async () => {
  const empty = { binary: (name: Via) => `/bin/${name}`, run: async () => '', platform }
  await elsewhere(empty)
})

describe('Gmail, Calendar and Drive through Claude Code or Codex', () => {
  it('reads claude.ai\'s connectors from `claude mcp list`, and only those', () => {
    expect(claudeConnectors(CLAUDE_LIST)).toEqual({ Gmail: 'connected', 'Google Drive': 'reconnect', 'Claude Docs': 'reconnect' })
    expect(claudeConnectors('claude.ai Gmail: https://x - not connected')).toEqual({ Gmail: 'reconnect' })
  })

  it('reads the installed Codex plugins, and nothing from what is not JSON', () => {
    expect([...codexPlugins(CODEX_LIST)]).toEqual(['gmail@openai-curated-remote', 'pdf@openai-primary-runtime', 'sharepoint@openai-curated-remote'])
    expect(codexPlugins('not json').size).toBe(0)
    expect(codexPlugins('null').size).toBe(0)
    expect(codexPlugins('{"installed": {}}').size).toBe(0)
    expect([...codexPlugins('{"installed": [null, {"pluginId": 3}, {"pluginId": "a@b"}]}')]).toEqual(['a@b'])
  })

  it('offers only the engines this computer has, each with its state and scope', async () => {
    const asked: string[][] = []
    const run: Run = async (command, args) => {
      asked.push([command, ...args])
      return command === '/bin/claude' ? CLAUDE_LIST : CODEX_LIST
    }
    const deps = { binary: (name: Via) => `/bin/${name}`, run, platform }
    const both = await elsewhere(deps)
    expect(both.engines).toEqual({ claude: true, codex: true })
    expect(both.connections).toEqual({
      gmail: { claude: 'connected', codex: 'installed' },
      google_calendar: { claude: 'not_connected', codex: 'not_connected' },
      google_drive: { claude: 'reconnect', codex: 'not_connected' },
      // One of its three plugins is in: Codex reaches it.
      microsoft_365: { claude: 'not_connected', codex: 'installed' },
    })
    expect(both.scopes.gmail).toEqual({ claude: 'Read, search, draft, send.', codex: 'Read, search, manage.', harness: 'Send only.' })
    // No Harness sign-in for it, and no Harness card: the apps draw it from here.
    expect(both.scopes.microsoft_365.harness).toBeUndefined()
    expect(both.services).toEqual([{ connector: 'microsoft_365', name: 'Microsoft 365', description: expect.stringContaining('Outlook') }])
    expect(asked).toEqual([['/bin/claude', 'mcp', 'list'], ['/bin/codex', 'plugin', 'list', '--json', '--marketplace', 'openai-curated-remote']])
    // ChatGPT connects each of Microsoft 365's plugins on its own: each with its state, for the apps to offer alone.
    const chatGpt = 'https://chatgpt.com/#settings/Connectors'
    expect(both.parts).toEqual({
      microsoft_365: [
        { plugin: 'outlook-email@openai-curated-remote', name: 'Outlook mail', icon: 'outlook_mail', state: 'not_connected', page: chatGpt },
        { plugin: 'outlook-calendar@openai-curated-remote', name: 'Outlook calendar', icon: 'outlook_calendar', state: 'not_connected', page: chatGpt },
        { plugin: 'sharepoint@openai-curated-remote', name: 'SharePoint', icon: 'sharepoint', state: 'installed', page: chatGpt },
      ],
    })
    // Each part's icon is one the apps carry (assets/web/icons, copied to the desktop and the phone).
    for (const part of both.parts.microsoft_365) expect(ICONS[part.icon]).toMatch(/^data:image\/png;base64,/)
    // Each service's own page in each engine's account, for adding an account there once it is in: the Codex
    // plugin's own where Codex names it, each one's list where not.
    expect(both.pages.gmail).toEqual({
      claude: 'https://claude.ai/new/#customize/connectors/id/gmail-gmailmcp',
      codex: 'https://chatgpt.com/settings/plugins-settings/plugin_connector_1p_gmail',
    })
    expect(both.pages.google_calendar.claude).toBe('https://claude.ai/new/#customize/connectors/id/google-calendar-calendarmcp')
    expect(both.pages.google_drive).toEqual({ claude: 'https://claude.ai/new/#customize/connectors/id/google-drive-drivemcp', codex: chatGpt })

    const none = await elsewhere({ binary: () => null, run })
    expect(none.engines).toEqual({ claude: false, codex: false })
    expect(none.connections.gmail).toEqual({})
    expect(none.parts).toEqual({})
    expect(none.pages.gmail).toEqual({})

    // An engine that cannot answer (signed out) reads as nothing connected through it, whatever it held. Logged by its
    // kind: what it says can name a path.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = await elsewhere({ ...deps, run: () => Promise.reject(new TypeError('not at /a/path')) })
    expect(failing.connections.gmail).toEqual({ claude: 'not_connected', codex: 'not_connected' })
    expect(warn.mock.calls).toEqual(['claude', 'codex'].map((name) => [`[connections] ${name} could not say what it holds: TypeError`]))
    warn.mockRestore()
  })

  it('lets a slow first read finish past the answer, once, so the next answer has it', async () => {
    // Codex just signed in reads ChatGPT's plugin catalog in about a minute, once (the MSI, 2026-11-12):
    // killed at the answer's 45 s it never saved it, and every later read started over and was killed again.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked: { args: string[], timeoutMs: number }[] = []
    let finish: (listing: string) => void = () => {}
    const slow: Run = (command, args, timeoutMs) => {
      asked.push({ args, timeoutMs })
      if (command === '/bin/claude') return Promise.resolve(CLAUDE_LIST)
      return new Promise((resolve) => { finish = resolve })
    }
    const deps = { binary: (name: Via) => `/bin/${name}`, run: slow, platform, answerMs: 5 }
    const [first, second] = await Promise.all([elsewhere(deps), elsewhere(deps)])
    expect(first.connections.gmail).toEqual({ claude: 'connected', codex: 'not_connected' })
    expect(second.connections.gmail).toEqual(first.connections.gmail)
    const codexReads = () => asked.filter((call) => call.args[0] === 'plugin')
    // Two pages asking at once share one read, and it is given minutes, not the answer's seconds.
    expect(codexReads()).toHaveLength(1)
    expect(codexReads()[0].timeoutMs).toBeGreaterThanOrEqual(5 * 60_000)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[connections] codex has not answered'))

    finish(CODEX_LIST)
    const fast: Run = async (command) => command === '/bin/claude' ? CLAUDE_LIST : CODEX_LIST
    const next = await elsewhere({ ...deps, run: fast })
    expect(next.connections.gmail).toEqual({ claude: 'connected', codex: 'installed' })
    // A later read that is slow too: what Codex held, not that it holds nothing.
    const slowAgain = await elsewhere(deps)
    finish(CODEX_LIST)
    expect(slowAgain.connections.gmail).toEqual({ claude: 'connected', codex: 'installed' })
    warn.mockRestore()
  })

  describe('on Windows', () => {
    const CLAUDE_CODE = '2.1.332 (Claude Code)\n'
    let dir = ''
    let bin = ''
    let warn = vi.spyOn(console, 'warn')
    let asked: string[] = []
    /** A `claude` that answers [version] when asked what it is. */
    function claude(version: () => Promise<string>) {
      const run: Run = async (_command, args) => {
        asked.push(args.join(' '))
        return args[0] === '--version' ? await version() : CLAUDE_LIST
      }
      return { binary: (name: Via) => name === 'claude' ? bin : null, run, platform: 'win32' as const }
    }
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'connector-claude-'))
      // Never run: it is there to be changed, or not.
      bin = join(dir, 'claude.exe')
      writeFileSync(bin, 'one')
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      asked = []
    })
    afterEach(() => {
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    })

    it('asks `claude` what it is before its list, once while it does not change', async () => {
      const deps = claude(async () => CLAUDE_CODE)
      for (const page of await Promise.all([elsewhere(deps), elsewhere(deps)])) expect(page.connections.gmail).toEqual({ claude: 'connected' })
      expect((await elsewhere(deps)).connections.gmail).toEqual({ claude: 'connected' })
      expect(asked).toEqual(['--version', 'mcp list', 'mcp list'])
      writeFileSync(bin, 'another')
      await elsewhere(deps)
      expect(asked.slice(3)).toEqual(['--version', 'mcp list'])
    })

    it('asks the Claude desktop app nothing more, and says so once', async () => {
      const app = claude(async () => '5.1231.2\n')
      for (let look = 0; look < 2; look++) expect((await elsewhere(app)).connections.gmail).toEqual({ claude: 'not_connected' })
      expect(asked).toEqual(['--version'])
      expect(warn.mock.calls).toEqual([['[connections] this claude is not Claude Code: it is not asked what it holds']])
      // Claude Code in its place is asked.
      writeFileSync(bin, 'another')
      expect((await elsewhere(claude(async () => CLAUDE_CODE))).connections.gmail).toEqual({ claude: 'connected' })
    })

    it('asks for no list when `claude` does not say what it is, and asks it again at the next look', async () => {
      const deps = claude(() => Promise.reject(new ConnectorError('Claude Code has been working (--version) for 1 minute. Try again in a minute.')))
      for (let look = 0; look < 2; look++) expect((await elsewhere(deps)).connections.gmail).toEqual({ claude: 'not_connected' })
      expect(asked).toEqual(['--version', '--version'])
    })

    it('asks Codex for its list alone', async () => {
      const run: Run = async (_command, args) => {
        asked.push(args.join(' '))
        return CODEX_LIST
      }
      const deps = { binary: (name: Via) => name === 'codex' ? '/bin/codex' : null, run, platform: 'win32' as const }
      expect((await elsewhere(deps)).connections.gmail).toEqual({ codex: 'installed' })
      expect(asked).toEqual(['plugin list --json --marketplace openai-curated-remote'])
    })
  })

  it('installs the Codex plugin, then answers the page to sign in on', async () => {
    const asked: string[][] = []
    // What it installs and removes; the list it reads for a plugin's page has its own test below.
    const run: Run = async (command, args) => { if (args[1] !== 'list') asked.push([command, ...args]); return '' }
    const deps = { binary: (name: string) => `/bin/${name}`, run }
    expect(await connectVia('gmail', 'codex', deps)).toEqual({ url: 'https://chatgpt.com/#settings/Connectors' })
    expect(asked).toEqual([['/bin/codex', 'plugin', 'add', 'gmail@openai-curated-remote']])
    expect(await connectVia('google_drive', 'claude', deps)).toEqual({ url: 'https://claude.ai/new/#customize/connectors/id/google-drive-drivemcp' })
    // Straight to its own connector, as Gmail, not the directory to look for it in.
    expect(await connectVia('microsoft_365', 'claude', deps)).toEqual({ url: 'https://claude.ai/new/#customize/connectors/id/microsoft-365' })
    expect(asked).toHaveLength(1)
    expect(await disconnectVia('google_calendar', 'codex', deps)).toEqual({})
    expect(asked.at(-1)).toEqual(['/bin/codex', 'plugin', 'remove', 'google-calendar@openai-curated-remote'])
    expect(await disconnectVia('gmail', 'claude', deps)).toEqual({ url: 'https://claude.ai/new/#customize/connectors/id/gmail-gmailmcp' })
    expect(asked).toHaveLength(2)
    // Microsoft 365 is three plugins to Codex: asked with none named (an app from before parts), all of them in and out.
    await connectVia('microsoft_365', 'codex', deps)
    await disconnectVia('microsoft_365', 'codex', deps)
    expect(asked.slice(2).map((call) => call.slice(2).join(' '))).toEqual([
      'add outlook-email@openai-curated-remote', 'add outlook-calendar@openai-curated-remote', 'add sharepoint@openai-curated-remote',
      'remove outlook-email@openai-curated-remote', 'remove outlook-calendar@openai-curated-remote', 'remove sharepoint@openai-curated-remote',
    ])
  })

  it('installs one of a service\'s plugins when it is named, and opens that plugin\'s own page on ChatGPT', async () => {
    // As Codex 0.167 lists them (the MSI, 2026-11-12): each plugin's `source.id` is its page on ChatGPT.
    const listing = JSON.stringify({
      installed: [
        { pluginId: 'gmail@openai-curated-remote', source: { source: 'remote', id: 'plugin_connector_1p_95d39881713c8191931482a62d6edff9' } },
        { pluginId: 'outlook-calendar@openai-curated-remote', source: { source: 'remote', id: 'plugin_connector_1p_fd0f4f41caa88191a9456514bbffa06d' } },
        { pluginId: 'sharepoint@openai-curated-remote', source: { source: 'remote', id: 'not/a plain id' } },
      ],
    })
    const asked: string[] = []
    const run: Run = async (_command, args) => { asked.push(args.join(' ')); return listing }
    const deps = { binary: (name: string) => `/bin/${name}`, run }
    expect(await connectVia('gmail', 'codex', deps))
      .toEqual({ url: 'https://chatgpt.com/settings/plugins-settings/plugin_connector_1p_95d39881713c8191931482a62d6edff9' })
    expect(await connectVia('microsoft_365', 'codex', deps, 'outlook-calendar@openai-curated-remote'))
      .toEqual({ url: 'https://chatgpt.com/settings/plugins-settings/plugin_connector_1p_fd0f4f41caa88191a9456514bbffa06d' })
    // An id that is not plainly one never becomes an address; ChatGPT's list opens instead.
    expect(await connectVia('microsoft_365', 'codex', deps, 'sharepoint@openai-curated-remote'))
      .toEqual({ url: 'https://chatgpt.com/#settings/Connectors' })
    // Removing one is removing it here, and nothing to open: no page asked for.
    asked.length = 0
    expect(await disconnectVia('microsoft_365', 'codex', deps, 'sharepoint@openai-curated-remote')).toEqual({})
    expect(asked).toEqual(['plugin remove sharepoint@openai-curated-remote'])
    asked.length = 0
    await connectVia('gmail', 'codex', deps)
    await connectVia('microsoft_365', 'codex', deps, 'outlook-calendar@openai-curated-remote')
    expect(asked.filter((call) => !call.startsWith('plugin list'))).toEqual([
      'plugin add gmail@openai-curated-remote', 'plugin add outlook-calendar@openai-curated-remote',
    ])
    // A plugin of another service, or none Codex has, is refused before anything is installed.
    asked.length = 0
    await expect(connectVia('microsoft_365', 'codex', deps, 'gmail@openai-curated-remote')).rejects.toThrow('Choose one of this service')
    await expect(connectVia('microsoft_365', 'codex', deps, 7)).rejects.toThrow('Choose one of this service')
    expect(asked).toEqual([])
    // Codex that cannot list: the plugin is in, and ChatGPT's list opens.
    let installs = 0
    const noList: Run = async (_command, args) => { if (args[1] === 'list') throw new Error('timed out'); installs++; return '' }
    expect(await connectVia('gmail', 'codex', { ...deps, run: noList })).toEqual({ url: 'https://chatgpt.com/#settings/Connectors' })
    expect(installs).toBe(1)
  })

  it('reads each plugin\'s page from what Codex lists, and nothing from what is not that', () => {
    expect(codexPluginPages('not json').size).toBe(0)
    expect(codexPluginPages('null').size).toBe(0)
    expect([...codexPluginPages(JSON.stringify({
      installed: [{ pluginId: 'a@m', source: { id: 'x_1' } }, { pluginId: 'b@m' }, null],
      available: [{ pluginId: 'c@m', source: { id: 'y_2' } }],
    }))]).toEqual([['a@m', 'https://chatgpt.com/settings/plugins-settings/x_1'], ['c@m', 'https://chatgpt.com/settings/plugins-settings/y_2']])
  })

  it('says why it cannot, in words a person can act on', async () => {
    const none = { binary: () => null, run: async () => '' }
    await expect(connectVia('gmail', 'codex', none)).rejects.toThrow('Codex is not installed')
    await expect(connectVia('gmail', 'claude', none)).rejects.toThrow('Claude Code is not installed')
    await expect(connectVia('linear', 'claude', none)).rejects.toThrow('Only Gmail, Google Calendar, Google Drive and Microsoft 365')
    await expect(connectVia(7, 'claude', none)).rejects.toThrow('Only Gmail')
    await expect(connectVia('gmail', 'opencode', none)).rejects.toThrow('Choose Claude or Codex')
    const broken = { binary: (name: string) => `/bin/${name}`, run: () => Promise.reject(new Error('exit 1')) }
    await expect(connectVia('gmail', 'codex', broken)).rejects.toThrow('could not install its plugin')
    await expect(disconnectVia('gmail', 'codex', broken)).rejects.toThrow('could not remove its plugin')
    // Codex gone since: nothing to remove here, only the account's page.
    // Codex gone since: nothing to remove, and nothing to open.
    expect(await disconnectVia('gmail', 'codex', none)).toEqual({})
  })

  it('finds an engine on the PATH it is given', () => {
    expect(engineBinary('claude', { PATH: '/nowhere' })).toBeNull()
  })
})

const RECORD = join(env.ADAPTER_DATA_DIR, 'engine-runs.json')
/** What the record holds; nothing when there is none, or it cannot be read. */
function recorded(): { pid: number | null }[] {
  try { return JSON.parse(readFileSync(RECORD, 'utf8')) as { pid: number | null }[] } catch { return [] }
}

describe('Gmail, Calendar and Drive beside the engine\'s other commands', () => {
  // Never an engine: what is started is a stand-in, and a program there is none of.
  const deps = { binary: () => '/nowhere/engine', platform }
  const LIST = 'plugin list --json --marketplace openai-curated-remote'
  const asks = [
    ['connecting', connectVia, 'plugin add', 120],
    ['removing', disconnectVia, 'plugin remove', 60],
  ] as const
  const held = new Set<() => void>()
  let warn = vi.spyOn(console, 'warn')
  const words = () => engine.started.map((command) => command.words)
  const lines = () => warn.mock.calls.map(([line]) => String(line))
  /** A refusal in the person's words, with what the log says of it. */
  const refusal = (line: string, code: string) => Object.assign(new ConnectorError(line), { code })
  /** A command of the devices' that has its engine's turn, until what this answers takes it back. */
  function runs(of: Parameters<typeof recordRunning>[1]): () => void {
    const takeBack = recordRunning(env.ADAPTER_DATA_DIR, of)
    held.add(takeBack)
    return () => { if (held.delete(takeBack)) takeBack() }
  }
  /** No timer of vitest's: those are the test's to turn once it has taken them. */
  async function until(ready: () => boolean): Promise<void> {
    for (const giveUp = performance.now() + 10_000; !ready();) {
      if (performance.now() > giveUp) throw new Error(`not in time: ${ready}`)
      await new Promise((done) => { setImmediate(done) })
    }
  }
  /** What [asked] answers or is refused with, once it waits on [timers] and they have run for [ms], and not before. */
  async function afterTime(ms: number, timers: () => boolean, asked: () => Promise<unknown>): Promise<unknown> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let over = false
    const said = asked().catch((error: unknown) => error).finally(() => { over = true })
    await until(() => over || timers())
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    return await said
  }

  beforeEach(() => {
    engine.started = []
    engine.onStart = () => {}
    turn.waited = 0
    turn.onWait = async () => {}
    // On Windows each start reads the process table, under a timer: the system's own would be counted with a case's timers.
    setProcessTableSource(async () => null)
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.useRealTimers()
    for (const takeBack of held) takeBack()
    held.clear()
    for (const command of engine.started) command.end(0)
    await until(() => recorded().length === 0)
    setProcessTableSource(null)
    warn.mockRestore()
    rmSync(RECORD, { recursive: true, force: true })
  })

  it('runs each from the home folder, and reads what it printed', async () => {
    engine.onStart = (command) => command.end(0, command.words === 'mcp list' ? CLAUDE_LIST : CODEX_LIST)
    expect((await elsewhere(deps)).connections.gmail).toEqual({ claude: 'connected', codex: 'installed' })
    expect(await connectVia('gmail', 'codex', deps)).toEqual({ url: 'https://chatgpt.com/settings/plugins-settings/plugin_connector_1p_gmail' })
    expect(await disconnectVia('gmail', 'codex', deps)).toEqual({})
    expect(words().sort()).toEqual(['mcp list', 'plugin add gmail@openai-curated-remote', LIST, LIST, 'plugin remove gmail@openai-curated-remote'])
    for (const { options } of engine.started) {
      expect(options).toMatchObject({ file: '/nowhere/engine', cwd: homedir(), env: { PATH: process.env.PATH, NO_COLOR: '1' }, stdin: 'ignore' })
    }
    expect(lines()).toEqual([])
  })

  it.each(asks)('%s says why it cannot when Codex answers no', async (_, ask) => {
    engine.onStart = (command) => command.end(1)
    await expect(ask('gmail', 'codex', deps)).rejects.toThrow('Codex could not')
    expect(engine.started).toHaveLength(1)
  })

  it.each(asks)('%s says its line at once when Codex\'s command is past its time, and starts nothing', async (_, ask) => {
    for (const [minutes, line] of [
      [3, 'Codex has been working (plugin marketplace add) for 3 minutes. Try again in a minute.'],
      [12, 'Codex has been working (plugin marketplace add) for 12 minutes. If it does not end, restart this computer.'],
    ] as const) {
      const takeBack = runs({ engine: 'codex', words: 'plugin marketplace add', minutes })
      await expect(ask('gmail', 'codex', deps)).rejects.toEqual(refusal(line, 'BUSY'))
      takeBack()
    }
    expect(turn.waited).toBe(0)
    expect(words()).toEqual([])
  })

  it.each(asks)('%s says its line after 15 s when Codex\'s command is in time, and starts nothing', async (_, ask) => {
    runs({ engine: 'codex', words: 'plugin list', minutes: 3, inTime: true })
    const began = Date.now()
    await expect(ask('gmail', 'codex', deps)).rejects.toEqual(refusal('Codex has been working (plugin list) for 3 minutes. Try again in a minute.', 'BUSY'))
    // The turn's clock runs on real time too, which a loaded computer has more of.
    expect(turn.waited + Date.now() - began).toBeGreaterThanOrEqual(14_000)
    expect(turn.waited).toBeLessThanOrEqual(15_000)
    expect(words()).toEqual([])
  })

  it.each(asks)('%s says its line when Codex is not done in its time, and starts none after it', async (_, ask, command, seconds) => {
    // Of Microsoft 365's three, the second.
    engine.onStart = (started) => { if (engine.started.length === 1) started.end(0) }
    const said = await afterTime(seconds * 1000, () => engine.started.length === 2 && vi.getTimerCount() === 1,
      () => ask('microsoft_365', 'codex', deps))
    expect(said).toEqual(refusal(
      `Codex has been working (${command}) for ${seconds / 60 > 1 ? '2 minutes' : '1 minute'}. Try again in a minute.`, 'STILL_RUNNING'))
    expect(words()).toEqual([`${command} outlook-email@openai-curated-remote`, `${command} outlook-calendar@openai-curated-remote`])
    expect(lines()).toEqual([`[engine] codex ${command} left running after ${seconds} s · pid ${process.pid}`])
  })

  it.each(asks)('%s says so when it could not be recorded, and starts nothing', async (_, ask) => {
    mkdirSync(RECORD)
    await expect(ask('gmail', 'codex', deps)).rejects
      .toEqual(refusal('Harness could not write its data folder (EISDIR), so it did not run Codex.', 'RECORD_EISDIR'))
    expect(words()).toEqual([])
  })

  it('reads Codex once a command of it that is in time has ended, Claude\'s read beside it; two pages share each', async () => {
    const takeBack = runs({ engine: 'codex', words: 'plugin marketplace add', inTime: true })
    const starts: string[] = []
    engine.onStart = (command) => {
      starts.push(`${command.words}, ${held.size} held`)
      command.end(0, command.words === 'mcp list' ? CLAUDE_LIST : CODEX_LIST)
    }
    // It ends once Claude's read has: one of Claude's that waited for it too would never run.
    turn.onWait = async () => {
      await until(() => starts.length > 0 && recorded().length === 1)
      takeBack()
    }
    const pages = await Promise.all([elsewhere(deps), elsewhere(deps)])
    for (const page of pages) expect(page.connections.gmail).toEqual({ claude: 'connected', codex: 'installed' })
    expect(starts).toEqual(['mcp list, 1 held', `${LIST}, 0 held`])
  })

  it('shows an engine whose turn is not had and that was never read as not connected, and logs why', async () => {
    engine.onStart = (command) => command.end(0, CODEX_LIST)
    runs({ engine: 'claude', words: 'plugin update', minutes: 3 })
    expect((await elsewhere(deps)).connections.gmail).toEqual({ claude: 'not_connected', codex: 'installed' })
    expect(words()).toEqual([LIST])
    expect(lines()).toEqual(['[connections] claude could not say what it holds: ConnectorError BUSY'])
  })

  it('shows what each engine last held while its turn is not had: a Remove that was refused can be tried again', async () => {
    engine.onStart = (command) => command.end(0, command.words === 'mcp list' ? CLAUDE_LIST : CODEX_LIST)
    const page = await elsewhere(deps)
    const takeBack = runs({ engine: 'codex', words: 'plugin marketplace add', minutes: 3 })
    runs({ engine: 'claude', words: 'plugin update', minutes: 3 })
    await expect(disconnectVia('gmail', 'codex', deps)).rejects.toThrow('Codex has been working')
    expect(await elsewhere(deps)).toEqual(page)
    expect(engine.started).toHaveLength(2)
    // Codex's turn is had: what it holds now.
    takeBack()
    engine.onStart = (command) => command.end(0)
    expect((await elsewhere(deps)).connections.gmail).toEqual({ claude: 'connected', codex: 'not_connected' })
  })

  it('shows what each engine last held when its read could not be recorded', async () => {
    engine.onStart = (command) => command.end(0, command.words === 'mcp list' ? CLAUDE_LIST : CODEX_LIST)
    const page = await elsewhere(deps)
    rmSync(RECORD, { force: true })
    mkdirSync(RECORD)
    expect(await elsewhere(deps)).toEqual(page)
    expect(lines().filter((line) => line.startsWith('[connections]')).sort())
      .toEqual(['claude', 'codex'].map((name) => `[connections] ${name} could not say what it holds: ConnectorError RECORD_EISDIR`))
  })

  it.each(asks)('%s drops what Codex last held once it worked, and not before', async (_, ask, command) => {
    const whileBusy = async () => {
      const takeBack = runs({ engine: 'codex', words: 'plugin marketplace add', minutes: 3 })
      const page = await elsewhere(deps)
      takeBack()
      return page.connections.gmail
    }
    let code = 1
    engine.onStart = (started) => {
      if (started.words.startsWith(command)) started.end(code)
      else started.end(0, started.words === 'mcp list' ? CLAUDE_LIST : CODEX_LIST)
    }
    await elsewhere(deps)
    await expect(ask('gmail', 'codex', deps)).rejects.toThrow('Codex could not')
    expect(await whileBusy()).toEqual({ claude: 'connected', codex: 'installed' })
    code = 0
    await ask('gmail', 'codex', deps)
    expect(await whileBusy()).toEqual({ claude: 'connected', codex: 'not_connected' })
  })

  it('shows what an engine that is not done in its time last held', async () => {
    const codexAlone: ElsewhereDeps = { binary: (name) => name === 'codex' ? '/nowhere/engine' : null, answerMs: 10 * 60_000 }
    engine.onStart = (command) => command.end(0, CODEX_LIST)
    const page = await elsewhere(codexAlone)
    engine.onStart = () => {}
    expect(await afterTime(5 * 60_000, () => engine.started.length === 2 && vi.getTimerCount() === 2, () => elsewhere(codexAlone))).toEqual(page)
  })

  it('shows an engine that is not done in its time and was never read as not connected, and logs why', async () => {
    const codexAlone: ElsewhereDeps = { binary: (name) => name === 'codex' ? '/nowhere/engine' : null, answerMs: 10 * 60_000 }
    // The answer's wait, and the read's.
    const said = await afterTime(5 * 60_000, () => engine.started.length === 1 && vi.getTimerCount() === 2, () => elsewhere(codexAlone))
    expect(said).toMatchObject({ connections: { gmail: { codex: 'not_connected' } } })
    expect(lines()).toEqual([
      `[engine] codex plugin list left running after 300 s · pid ${process.pid}`,
      '[connections] codex could not say what it holds: ConnectorError STILL_RUNNING',
    ])
  })

  it('opens ChatGPT\'s list when the plugin is in and Codex is busy by then', async () => {
    engine.onStart = (command) => {
      void until(() => recorded()[0]?.pid === process.pid).then(() => {
        runs({ engine: 'codex', words: 'plugin marketplace add', minutes: 3 })
        command.end(0)
      })
    }
    expect(await connectVia('gmail', 'codex', deps)).toEqual({ url: 'https://chatgpt.com/#settings/Connectors' })
    expect(words()).toEqual(['plugin add gmail@openai-curated-remote'])
  })
})
