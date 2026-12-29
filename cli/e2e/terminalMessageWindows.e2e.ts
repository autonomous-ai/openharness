/**
 * A person's message on Windows, where the pane is in the pty host:
 * - to a Terminal, whose shell is PowerShell (terminalMessage.e2e.ts, #6067);
 * - one that waits when Harness restarts (messageOverRestart.e2e.ts, #6058): its sender hears what became of it, it is typed
 *   once at most, and words Harness left in a box are never sent joined to the next message. `harness stop` is a message to the
 *   daemon there, not a signal. The message whose words those are goes once when it is sent again (#6394). Command Code, which
 *   takes no typing mid-turn, is a stand-in; Claude Code and Codex are the fake engines.
 *   Nothing is proved absent by a wait: the app's connection has closed, or a later message has been typed.
 *
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { WebSocket } from 'ws'
import { openLocalWs } from '../src/lib/localTransport.js'
import { LocalClient, type Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { leavesQuestionsUnanswered, PlainTerminal, refusesAnAgentsMessage, severalLinesAreAPaste } from './harness/plainTerminal.js'
import { npmEngine, startWindowsAccounts } from './harness/windowsAccounts.js'
import { startWindowsDaemon, type WindowsDaemon, type WindowsDaemonOptions } from './harness/windowsDaemon.js'

const ASK = `Add-Content answers 'asking'; $a = Read-Host 'Delete the old files? [Y/n]'; Add-Content answers "1=[$a]"; $b = Read-Host 'Really? [Y/n]'; Add-Content answers "2=[$b]"`

/** How long a new PowerShell may take to its first command's end: three start at once on a busy runner. */
const SHELL_READY_MS = 120_000

it.runIf(process.platform === 'win32')('a message to a Terminal under PowerShell is typed with one Enter, does what a paste by hand does, and is refused when meant for an agent that ended or once the shell has ended', async () => {
  const d = await startWindowsDaemon()
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-100).join('\n')}`) })
  try {
    const client = await LocalClient.over(openLocalWs(d.dataDir, d.port, (url, headers) => new WebSocket(url, { headers })), readFileSync(join(d.root, 'computer-id'), 'utf8').trim())
    const [asked, byHand, sent] = await Promise.all(['asked', 'by-hand', 'sent'].map((what) => PlainTerminal.open(client, join(d.root, 'work', what), /PS [A-Z]:\\/)))

    // Once the first message ran no command in 30 s on a runner (#6240), likely a new PowerShell slow to run its first one.
    // So each runs one before, and says how long it took. The first comes as a message, to a PowerShell that has run
    // nothing: a slow start has its time, and an Enter lost there still fails.
    const from = Date.now(), first = "Get-Command Read-Host | Out-Null; Add-Content ready 'ready'"
    await Promise.all([asked, byHand, sent].map(async (terminal, i) => {
      if (terminal === asked) expect((await terminal.send(first))()).toEqual([['message_outcome', 'sent', undefined]])
      else terminal.type(`${first}\r`)
      await until(`PowerShell ${i + 1} to run its first command`, () => terminal.lines('ready').length > 0, SHELL_READY_MS)
        .catch((error: unknown) => { console.log(`---- PowerShell ${i + 1} shows\n${terminal.shown()}`); throw error })
      console.log(`[terminal] PowerShell ${i + 1} ran its first command in ${Date.now() - from} ms`)
    }))

    await leavesQuestionsUnanswered(asked, ASK)

    await refusesAnAgentsMessage(asked, (word) => `Add-Content ran-by '${word}'`)

    // PowerShell runs each line as it comes. None asks a question: whether the Enter or the next line answers one there
    // turns on which comes first.
    await severalLinesAreAPaste(byHand, sent, ['a', 'b', 'c'].map((line) => `Add-Content ran '${line}'`),
      () => byHand.lines('ran').includes('b'), ["Add-Content ran 'end'"])

    // Which words depends on whether the core has closed the row by then.
    expect((await asked.send('exit'))()).toEqual([['message_outcome', 'sent', undefined]])
    await until('the shell to end', () => client.frames.some((frame) => frame.type === 'terminal_closed'), 30_000)
    expect(await asked.refused('dir')).toMatch(/^(?:Not sent: this terminal has ended\. Open a new one|This harness is no longer available)\.$/)
    client.close()
  } finally {
    await d.close()
  }
}, 180_000 + SHELL_READY_MS)

type Row = Record<string, any>
const MESSAGE = 'the waiting message'
const AFTER = 'a later message'
const REFUSED = { state: 'refused', message: 'Harness restarted before this message was sent. Send it again.' }

/** What a test opened, closed in the reverse order. */
const opened: Array<() => unknown> = []
afterEach(async () => { while (opened.length) await opened.pop()!() })

/** Every line the engine was sent, in order, as its stand-in notes them. */
const linesOf = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string) : []

/** The app, over every connection it has to [d]: what it sends, and what it is told became of that. */
class App {
  private readonly clients: LocalClient[] = []
  constructor(private readonly d: WindowsDaemon) {
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-80).join('\n')}`) })
  }

  get client(): LocalClient { return this.clients.at(-1)! }

  async connect(): Promise<this> {
    const { d } = this
    this.clients.push(await LocalClient.over(openLocalWs(d.dataDir, d.port, (url, headers) => new WebSocket(url, { headers })), readFileSync(join(d.root, 'computer-id'), 'utf8').trim()))
    opened.push(() => this.client.close())
    return this
  }

  async create(engine: string): Promise<string> {
    const cwd = join(this.d.root, 'work', engine)
    mkdirSync(cwd, { recursive: true })
    const made = await this.client.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    await this.active(made.agent.id, true)
    return made.agent.id
  }

  /** Until the agent runs, on its conversation when it is to have one. */
  async active(id: string, conversation: boolean): Promise<void> {
    await until('the agent', async () => {
      const row = (await this.client.request<{ agents: Row[] }>('agents_list', {}, 30_000)).agents.find((agent) => agent.id === id)
      return row?.status === 'active' && (!conversation || row.sessionId)
    }, 60_000, 100)
  }

  send(agentId: string, content: string, engine?: string): string {
    const messageId = randomUUID()
    this.client.send('message', { agentId, content, messageId, ...(engine ? { engine } : {}) })
    return messageId
  }

  told(messageId: string): Array<{ state: string; message?: string }> {
    return this.clients.flatMap(({ frames }) => frames).filter((frame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId)
      .map(({ payload }) => ({ state: payload!.state, ...(payload!.message ? { message: payload!.message } : {}) }))
  }

  /** What became of it, once and for all: that it waits is told before. */
  outcomes(messageId: string) { return this.told(messageId).filter(({ state }) => state !== 'waiting') }

  async waits(messageId: string): Promise<void> {
    await until('the app told that its message waits', () => this.told(messageId).length > 0, 60_000, 50)
    expect(this.told(messageId).map(({ state }) => state)).toEqual(['waiting'])
  }

  async press(agentId: string, key: string): Promise<void> {
    expect(await this.client.request('agent_keys', { agentId, keys: [key] })).toMatchObject({ ok: true, pressed: 1 })
  }

  /** Closed: what the old daemon had to say has all come. */
  async heardAll(): Promise<void> { await until('the connection to close', () => this.client.closed, 15_000, 25) }

  async back(id: string, conversation = true): Promise<void> {
    await this.heardAll()
    await (await this.connect()).active(id, conversation)
  }

  /** `harness stop`, as a person runs it. */
  async stop(): Promise<void> {
    expect(await this.d.harness(['stop'])).toMatchObject({ code: 0, stdout: expect.stringMatching(/^machine stopped/) })
    await this.heardAll()
  }
}

/** Command Code 1.82.3 as a stand-in: each line sent is noted in [dir]'s `sent` and opens a turn that takes no typing, held
 *  until `release` is there and written to its conversation at its end alone. It says itself what its hooks would: Harness
 *  installs none here, as the profile's name holds characters cmd.exe reads as its own (quoteHookCommand). */
const COMMAND_CODE = (profile: string, dir: string): string => `
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
if (!process.stdin.isTTY || process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.82.3 --force'); process.exit(0) }
const [profile, dir] = ${JSON.stringify([profile, dir])}
const sessionId = randomUUID(), transcriptPath = join(profile, '.commandcode', 'projects', 'work', sessionId + '.jsonl')
const wrote = (role, text) => appendFileSync(transcriptPath, JSON.stringify({ type: 'message', id: randomUUID(), message: { role, content: [{ type: 'text', text }], meta: { source: role === 'user' ? 'user' : 'model' } } }) + '\\n')
const [instance, paneId] = (process.env.HARNESS_PANE ?? '').split(':')
const hook = (route, hookEvent) => fetch('http://127.0.0.1:' + readFileSync(join(dir, 'port'), 'utf8') + '/api/hook/' + route, { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-harness-hook-token': readFileSync(join(profile, '.harness', 'data', 'hook-credential'), 'utf8').trim() },
  body: JSON.stringify({ engine: 'commandcode', sessionId, cwd: process.cwd(), transcriptPath, callerPid: process.pid, runtimeHints: [{ backend: 'ptyhost', instance, paneId }], hookEvent }) })
let line = '', turn = null
const draw = () => process.stdout.write('\\x1b[2J\\x1b[HOld answer\\r\\n› ' + line + '\\r\\n' + (turn === null ? '? for shortcuts' : 'esc to interrupt'))
mkdirSync(dirname(transcriptPath), { recursive: true })
wrote('user', 'Old prompt')
wrote('assistant', 'Old answer')
process.stdin.setRawMode(true)
process.stdin.on('data', (keys) => {
  for (const key of keys.toString('utf8').replace(/\\x1b\\[20[01]~/g, '')) {
    if (key !== '\\r' && key !== '\\n') { line += key; continue }
    if (line) appendFileSync(join(dir, 'sent'), JSON.stringify(line) + '\\n')
    turn = line || turn
    line = ''
  }
  draw()
})
setInterval(() => {
  if (turn === null || !existsSync(join(dir, 'release'))) return
  wrote('user', turn)
  wrote('assistant', 'Done')
  turn = null
  draw()
  hook('turn-stop', 'Stop')
}, 100)
draw()
hook('session-start', 'SessionStart')
`

/** A message queued behind Command Code's open turn when [restart] comes: refused once, and never typed. */
async function refusedOnce(options: WindowsDaemonOptions, restart: (app: App, d: WindowsDaemon) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'harness-commandcode-win-'))
  opened.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const sent = join(dir, 'sent')
  const d = await startWindowsDaemon({ ...options, env: { ...options.env, COMMANDCODE_PATH: join(dir, 'command-code.cmd') },
    prepare: ({ profile }) => npmEngine(dir, 'command-code', 'node_modules\\command-code\\dist\\index.mjs', COMMAND_CODE(profile, dir)),
  })
  opened.push(() => d.close())
  writeFileSync(join(dir, 'port'), String(d.port))
  const app = await new App(d).connect(), id = await app.create('commandcode')
  app.send(id, 'work on it')
  await until('its turn', () => linesOf(sent).length > 0, 60_000, 50)
  const messageId = app.send(id, MESSAGE)
  await until('the message queued', () => d.log().includes('queued · engine=commandcode'), 30_000, 25)
  await restart(app, d)
  await app.back(id)
  writeFileSync(join(dir, 'release'), '')
  // Typed after it, were it still to come.
  app.send(id, AFTER)
  await until('the later message typed', () => linesOf(sent).includes(AFTER), 60_000, 50)
  expect(linesOf(sent)).toEqual(['work on it', AFTER])
  expect(app.outcomes(messageId), 'what the app was told became of its message').toEqual([REFUSED])
}

/** Where the run's bundle is offered as an update, once the test says so. Every other download finds nothing there. */
async function updates(): Promise<{ env: Record<string, string>; offer: () => void }> {
  const file = (name: string) => readFileSync(join(dirname(process.env.E2E_BUNDLE_PATH!), name))
  const version = /^\/\*! harness v(\S+)/m.exec(file('cli.js').subarray(0, 1_000).toString())![1]
  let offered = false
  const server = createServer((request, response) => {
    const name = request.url!.slice(1)
    if (offered && name === 'metadata.json') {
      const described = (name: string) => ({ url: `${origin}/${name}`, sha256: createHash('sha256').update(file(name)).digest('hex'), size: file(name).length })
      response.end(JSON.stringify({ cli: { version, cli: described('cli.js'), notify: described('notify.mjs') } }))
    } else if (name === 'cli.js' || name === 'notify.mjs') response.end(file(name))
    else { response.statusCode = 404; response.end() }
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  opened.push(() => new Promise<void>((done) => server.close(() => done())))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { offer: () => { offered = true }, env: {
    ADAPTER_UPDATE_DISABLE: 'false', ADAPTER_UPDATE_URL: `${origin}/metadata.json`, ADAPTER_UPDATE_CHECK_MS: '1000', ADAPTER_UPDATE_SLOT_SEC: '-1',
    HARNESS_TUI_MANIFEST_URL: `${origin}/tui`, ADAPTER_RUNTIME_METADATA_URL: `${origin}/runtime`, ADAPTER_GRID_RUNTIME_METADATA_URL: `${origin}/grid`,
  } }
}

const FIRST = `the first ask ${'with many words '.repeat(40)}`.trim()
/** Codex in a turn, FIRST in its box with its Enter held back and its sender told that it waits. */
async function enterHeld() {
  const { d, close } = await startWindowsAccounts(() => ({ accountId: 'ada', rateLimits: {} }), { agents: true })
  opened.push(close)
  const app = await new App(d).connect(), id = await app.create('codex')
  await app.client.turn(id, 'hello')
  const started = app.client.next((frame) => frame.type === 'turn_started' && frame.agentId === id, 60_000, 'the turn')
  app.send(id, '!until gate')
  await started
  // The stand-in takes the paste and draws no box until its turn is stopped, so nothing says that an Enter is safe
  // (fakeEngine.mjs `composer.hide`): Windows has no signal to hold a reader still with.
  writeFileSync(join(d.root, 'composer.hide'), '')
  const messageId = app.send(id, FIRST)
  await app.waits(messageId)
  const mark = (): Row | undefined => (JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')) as Row[]).find(({ agentId }) => agentId === id)?.wordsInBox
  /** On disk and in the log: that words may be in the box, and nothing of them. */
  const saysNoWord = (): void => {
    expect.soft(Object.keys(mark() ?? {}).sort(), 'the mark on the row').toEqual(['at', 'process'])
    const kept = `${readFileSync(join(d.dataDir, 'registry.json'), 'utf8')}\n${d.log()}`
    for (const words of ['the first ask', 'with many words', messageId.slice(0, 8)]) expect.soft(kept).not.toContain(words)
  }
  /** Harness started again on a box that holds FIRST: the next message waits until the person cleared it, then goes alone. */
  const neverJoined = async (): Promise<void> => {
    const sent = (): string[] => linesOf(join(d.root, 'submitted-prompts')).slice(2).map((line) => line.replace(/(with many words ?)+/, '… '))
    await d.start()
    await app.back(id)
    const ended = app.client.next((frame: Frame) => frame.type === 'turn_ended' && frame.agentId === id, 30_000, 'the stopped turn to end')
    await app.press(id, 'Escape')
    await ended
    const after = app.send(id, AFTER)
    await until('the next message sent, or told to wait', () => sent().length > 0 || app.told(after).length > 0, 60_000, 50)
    expect(sent(), 'what the engine was sent, the first words still in its box').toEqual([])
    await app.waits(after)
    await app.press(id, 'C-c')
    await until('the next message sent', () => sent().length > 0, 60_000, 50)
    await until('the app told that it was', () => app.outcomes(after).length > 0, 60_000, 50)
    expect(app.outcomes(after)).toEqual([{ state: 'sent' }])
    expect(sent()).toEqual([AFTER])
    await until('the mark gone from the row', () => !mark(), 15_000, 50)
  }
  return { d, app, messageId, mark, saysNoWord, neverJoined }
}

describe.runIf(process.platform === 'win32')('a message that waits when Harness restarts', () => {
  it('for Command Code, a turn open, `harness stop`: is refused once, and never typed', () => refusedOnce({}, async (app, d) => {
    await app.stop()
    await d.start()
  }))

  it('for Command Code, a turn open, an update: is refused once, and never typed', async () => {
    const { env, offer } = await updates()
    await refusedOnce({ env, installed: '0.0.0' }, async (_app, d) => {
      const from = d.log().length, said = (words: string) => until(`the log to say "${words}"`, () => d.log().slice(from).includes(words), 120_000)
      offer()
      await said('core exited (code 75) for an update')
      await said('[cli] ready')
    })
  }, 300_000)

  it('in Codex\'s box, its Enter held back, `harness stop`: its sender is told so once, and the next message is never joined to it', async () => {
    const { app, messageId, saysNoWord, neverJoined } = await enterHeld()
    await app.stop()
    expect.soft(app.outcomes(messageId).map(({ state }) => state), 'what the app was told became of its message').toEqual(['in_prompt'])
    saysNoWord()
    await neverJoined()
  })

  it('in Codex\'s box, its Enter held back, Harness ended by pid: the next message is never joined to it', async () => {
    const { d, mark, saysNoWord, neverJoined } = await enterHeld()
    // The app hears that it waits a moment before the mark is on disk.
    await until('registry.json to say that words may be in the box (wordsInBox)', mark, 15_000, 10)
    await d.kill()
    saysNoWord()
    await neverJoined()
  })

  // Pasted and short of its Enter as Harness goes: the same message sent again was typed behind its own words, or waited for them (#6394).
  it.each(['claude', 'codex'] as const)('in %s\'s box, its Enter held back, `harness stop` or ended by pid: sent again it goes once, and the next one goes', async (engine) => {
    const { d, close } = await startWindowsAccounts(() => engine === 'claude' ? { email: 'ada@example.invalid', orgId: 'org-ada', orgName: 'Ada', subscriptionType: 'max' }
      : { accountId: 'ada', rateLimits: {} }, { agents: true })
    opened.push(close)
    const app = await new App(d).connect(), id = await app.create(engine), sent = (): string[] => linesOf(join(d.root, 'submitted-prompts'))
    await app.client.turn(id, 'hello')
    for (const [round, goes] of [() => app.stop(), () => d.kill()].entries()) {
      const message = `${MESSAGE} ${round}`, after = `${AFTER} ${round}`, before = sent()
      writeFileSync(join(d.root, 'composer.hide'), '')
      await app.waits(app.send(id, message))
      await goes()
      expect(sent(), 'not entered before Harness went').toEqual(before)
      writeFileSync(join(d.root, 'composer.show'), '')
      await d.start()
      await app.back(id)
      const again = app.send(id, message)
      await until('the app told that it went', () => app.outcomes(again).length > 0, 60_000, 50)
      expect(app.outcomes(again)).toEqual([{ state: 'sent' }])
      app.send(id, after)
      await until('the next message typed', () => sent().some((line) => line.includes(after)), 60_000, 50)
      expect(sent()).toEqual([...before, message, after])
    }
  })

  it('for a Terminal\'s pane, `harness stop`: is refused once, and never typed', async () => {
    const d = await startWindowsDaemon()
    opened.push(() => d.close())
    const app = await new App(d).connect()
    const terminal = await PlainTerminal.open(app.client, join(d.root, 'work', 'stopped'), /PS [A-Z]:\\/)
    // One longer than 500 characters is given 400 ms before its Enter (lib/submitTiming.ts): the stop comes well before the
    // last of eight, the most that wait for a pane.
    const sent = Array.from({ length: 8 }, (_, at) => app.send(terminal.id, `Add-Content ran '${at}' # ${'and a long note '.repeat(32)}`, 'terminal'))
    await until('the first one sent', () => app.outcomes(sent[0]).length > 0, 30_000, 10)
    await app.stop()
    // The one being typed as the stop came is waited for: sent, or in doubt.
    const states = sent.map((id) => app.outcomes(id)[0]?.state)
    const typed = states.flatMap((state, at) => state === 'sent' || state === 'unknown' ? [at] : [])
    const waited = sent.slice(typed.length)
    expect(typed).toEqual(typed.map((_, at) => at))
    expect(waited.length, 'how many the stop found waiting').toBeGreaterThan(0)
    expect(waited.map((id) => app.outcomes(id)), 'what the app was told became of those that waited').toEqual(waited.map(() => [REFUSED]))

    await d.start()
    await app.back(terminal.id, false)
    app.send(terminal.id, "Add-Content ran 'after'", 'terminal')
    await until('the later message to run', () => terminal.lines('ran').includes('after'), 30_000, 50)
    const ran = terminal.lines('ran')
    expect(typed.filter((at) => states[at] === 'sent').every((at) => ran.includes(String(at)))).toBe(true)
    expect(ran.filter((at) => at !== 'after' && !typed.includes(Number(at))), 'what ran of those that waited').toEqual([])
  })
})
