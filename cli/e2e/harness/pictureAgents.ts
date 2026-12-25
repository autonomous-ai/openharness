/**
 * Real Claude Code and Codex, given pictures by a Mac's general clipboard, for pictureClipboardMac.e2e.ts (#6162). An agent
 * reads no other clipboard, and everywhere but on GitHub's own Mac a person's copy lies there: so each way from here to it
 * asks [onlyOnNobodysMac] before anything else (src/testing/pictureAgents.spec.ts holds that).
 *
 * No account, no key and no real model: the agents come from npm, live under a home of their own on a private tmux server,
 * and talk to [StandInModel]. They are read, and their pictures put in, by the core's own code.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { putPictures, type PictureLook, type PutPictures } from '../../src/core/messagePictures.js'
import { screen as claudeScreen } from '../../src/engines/claude/screen.js'
import { submission as claudeSubmission } from '../../src/engines/claude/submission.js'
import { screen as codexScreen } from '../../src/engines/codex/screen.js'
import { submission as codexSubmission } from '../../src/engines/codex/submission.js'
import { copyPictureOnMac, type MacCopy } from '../../src/lib/macClipboard.js'
import type { RegisteredSession } from '../../src/lib/registry.js'
import type { TerminalBackendCoordinator } from '../../src/lib/terminalBackendCoordinator.js'
import { TerminalBinaryKind } from '../../src/lib/terminalBinary.js'
import { TerminalStreamManager } from '../../src/lib/terminalStreamManager.js'
import { TERMINAL_ACTION_SUCCEEDED, terminalActionNotStarted, type TerminalStreamHandle } from '../../src/lib/terminalTypes.js'
import { tmuxCaptureArgs } from '../../src/lib/tmuxCapture.js'
import { isolatedTmux, type IsolatedTmux } from '../../src/testing/isolatedTmux.js'
import { until } from './daemon.js'

const exec = promisify(execFile)

/** Whether nobody's copy lies on this computer's clipboard: GitHub's own Mac, not a runner on somebody's. */
export const nobodysMac = (platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): boolean =>
  platform === 'darwin' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'

function onlyOnNobodysMac(): void {
  if (!nobodysMac()) throw new Error('this computer\'s clipboard may be a person\'s: only GitHub\'s own Mac runs this')
}

// ---- The agents, as npm has them ----------------------------------------------------------------------------------------

export type PictureEngine = 'claude' | 'codex'
const VERSIONS = ['@anthropic-ai/claude-code@2.1.358', '@openai/codex@0.180.0']
const READERS = {
  claude: { screen: claudeScreen, submission: claudeSubmission },
  codex: { screen: codexScreen, submission: codexSubmission },
}

/** Each agent's command, once npm has put both into [folder]. */
export async function installAgents(folder: string): Promise<Record<PictureEngine, string[]>> {
  onlyOnNobodysMac()
  await exec('npm', ['install', '--prefix', folder, '--no-audit', '--no-fund', ...VERSIONS], { timeout: 180_000 })
  const modules = join(folder, 'node_modules')
  return {
    claude: [join(modules, '.bin', 'claude'), '--permission-mode', 'default'],
    // As Harness starts it (src/engines/codex/launch.ts).
    codex: [process.execPath, join(modules, '@openai', 'codex', 'bin', 'codex.js'), '--no-daemon', '-c', 'tui.fullscreen_transcript=false'],
  }
}

// ---- Pictures, each of one colour, so that a request says which came -----------------------------------------------------

/** [colour]: as [coloursOf] names it. */
export interface Picture { path: string; colour: string }

/** What a channel may be, far enough apart for a colour that an agent or AppKit has changed a little. */
const LEVELS = [30, 128, 225]
const WIDTH = 480, HEIGHT = 320
let made = 0

/** A plain PNG in [folder], of another colour than the 26 before it. */
export function makePicture(folder: string): Picture {
  const n = made++, colour = [n, Math.floor(n / 3), Math.floor(n / 9)].map((at) => LEVELS[at % 3]!)
  const part = (type: string, data: Buffer): Buffer => {
    const size = Buffer.alloc(4), sum = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]) // 8 bits a channel, no alpha
  head.writeUInt32BE(WIDTH, 0)
  head.writeUInt32BE(HEIGHT, 4)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(WIDTH * 3, Buffer.from(colour))])
  const path = join(folder, `picture-${n}.png`)
  writeFileSync(path, Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), part('IHDR', head),
    part('IDAT', deflateSync(Buffer.concat(Array<Buffer>(HEIGHT).fill(row)))), part('IEND', Buffer.alloc(0))]))
  return { path, colour: colour.join() }
}

/** The colours of [pictures], as an agent sent them: any kind that macOS reads, by its own tool. */
async function coloursOf(pictures: readonly string[]): Promise<string[]> {
  const folder = mkdtempSync(join(tmpdir(), 'sent-'))
  return Promise.all(pictures.map(async (base64, n) => {
    const sent = join(folder, `${n}`), pixel = join(folder, `${n}.bmp`)
    await writeFile(sent, Buffer.from(base64, 'base64'))
    await exec('sips', ['-z', '1', '1', '-s', 'format', 'bmp', sent, '--out', pixel], { timeout: 10_000 })
    const bmp = await readFile(pixel), at = bmp.readUInt32LE(10)
    const channels = [bmp[at + 2]!, bmp[at + 1]!, bmp[at]!] // blue comes first there
    const levels = channels.map((value) => LEVELS.find((level) => Math.abs(level - value) < 40))
    return levels.includes(undefined) ? `none of ours: ${channels.join()}` : levels.join()
  }))
}

// ---- The clipboard ----------------------------------------------------------------------------------------------------------

/** Every write of ours and every question whose it is, in ms, for the run's log. */
export const times = { write: [] as number[], stillOurs: [] as number[], mark: [] as number[] }

async function timed<T>(into: number[], work: () => Promise<T>): Promise<T> {
  const began = performance.now()
  const result = await work()
  into.push(performance.now() - began)
  return result
}

/** Our own write, on the general clipboard. */
export async function copyOurs(path: string): Promise<MacCopy> {
  onlyOnNobodysMac()
  const copy = await timed(times.write, () => copyPictureOnMac(path))
  return copy.state === 'written' ? { ...copy, stillOurs: () => timed(times.stillOurs, copy.stillOurs) } : copy
}

/** Somebody else at this Mac: each line on its stdin is a copy, of its picture or of words, and is answered once that lies there. */
const STRANGER = `
ObjC.import('AppKit')
function run(argv) {
  const say = (word) => { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(word + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  const board = $.NSPasteboard.generalPasteboard, picture = $.NSData.dataWithContentsOfFile(argv[0])
  const stdin = $.NSFileHandle.fileHandleWithStandardInput
  say('ready')
  for (let line = stdin.availableData; Number(line.length) > 0; line = stdin.availableData) {
    const what = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(line, $.NSUTF8StringEncoding)).trim()
    board.clearContents
    if (what === 'words') board.setStringForType('some made-up words of a stranger', 'public.utf8-plain-text')
    else board.setDataForType(picture, 'public.png')
    say('copied')
  }
}`

export interface Stranger { copies(what: 'a picture' | 'words'): Promise<void>; leaves(): void }

/** A stranger whose picture is the one at [path]. */
export async function startStranger(path: string): Promise<Stranger> {
  onlyOnNobodysMac()
  const tool: ChildProcess = spawn('osascript', ['-l', 'JavaScript', '-e', STRANGER, path], { stdio: ['pipe', 'pipe', 'inherit'] })
  const words = createInterface({ input: tool.stdout! })[Symbol.asyncIterator]()
  const hears = async (word: string): Promise<void> => {
    const late = setTimeout(() => tool.kill('SIGKILL'), 10_000) // which ends its words
    const { value } = await words.next()
    clearTimeout(late)
    if (value !== word) throw new Error(`the stranger said ${value}, not ${word}`)
  }
  await hears('ready')
  let last = Promise.resolve()
  return {
    // One at a time: two lines at once would be read as one.
    copies: (what) => (last = last.then(() => { tool.stdin!.write(`${what}\n`); return hears('copied') })),
    leaves: () => { tool.stdin!.end() },
  }
}

// ---- The model, which writes down what it is sent and answers `done` ---------------------------------------------------------

type Block = { type: string; text?: string; image_url?: string; source?: { data: string } }
type Message = { role?: string; content?: string | Block[] }

class StandInModel {
  /** The person's turns, each with all its messages. */
  private readonly turns: Message[][] = []
  private answers = 0
  private constructor(private readonly server: Server) {}

  static async listen(): Promise<StandInModel> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => model.take(req.url!.split('?')[0]!, Buffer.concat(chunks).toString(), res))
    })
    const model = new StandInModel(server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return model
  }

  get base(): string { return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}` }
  close(): void { this.server.close(); this.server.closeAllConnections() }

  /** The pictures of the message with [words] in it, in their order; null while it has not come. */
  sentWith(words: string): string[] | null {
    for (const messages of this.turns) {
      const message = messages.findLast(({ role, content }) => role === 'user' && JSON.stringify(content).includes(words))
      if (!message || typeof message.content === 'string') continue
      return message.content!.flatMap((block) => block.type === 'image' ? [block.source!.data]
        : block.type === 'input_image' ? [block.image_url!.replace(/^data:[^,]*,/, '')] : [])
    }
    return null
  }

  private take(path: string, text: string, res: ServerResponse): void {
    const json = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const claude = path.endsWith('/messages')
    if (path.endsWith('/count_tokens')) { json(200, { input_tokens: 100 }); return }
    if (!claude && !path.endsWith('/responses')) { json(404, {}); return }
    const body = JSON.parse(text)
    // Each asks for a title and the like on its own, with the person's words in it: no turn of theirs.
    if (claude ? (body.tools?.length ?? 0) > 3 : !/single-line task title/i.test(text)) this.turns.push(claude ? body.messages : body.input)
    const id = `${++this.answers}`
    const events = claude ? claudeAnswer(id, body.model) : codexAnswer(id)
    if (claude && !body.stream) { json(200, { ...claudeMessage(id, body.model), content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    res.end()
  }
}

const claudeMessage = (id: string, model: string) =>
  ({ id: `msg_${id}`, type: 'message', role: 'assistant', model, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 5 } })
const claudeAnswer = (id: string, model: string) => [
  { type: 'message_start', message: { ...claudeMessage(id, model), content: [], stop_reason: null } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
]
const codexAnswer = (id: string) => [
  { type: 'response.created', response: { id: `r${id}` } },
  { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: `m${id}`, content: [{ type: 'output_text', text: 'done' }] } },
  { type: 'response.completed', response: { id: `r${id}`, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 },
    output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 105 } } },
]

// ---- An agent in its terminal -------------------------------------------------------------------------------------------------

/** What each needs to start with no question: its first run done, its folder trusted, and the stand-in for its model. */
function configure(engine: PictureEngine, home: string, work: string, model: string): NodeJS.ProcessEnv {
  const folder = join(home, `.${engine}`)
  mkdirSync(folder)
  if (engine === 'claude') {
    writeFileSync(join(folder, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark',
      projects: { [work]: { hasTrustDialogAccepted: true, allowedTools: [] } } }))
    return { CLAUDE_CONFIG_DIR: folder, ANTHROPIC_BASE_URL: model, ANTHROPIC_AUTH_TOKEN: 'stub-not-a-key', DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }
  }
  writeFileSync(join(folder, 'config.toml'), [
    'model_provider = "stub"', 'approval_policy = "on-request"', 'sandbox_mode = "workspace-write"', 'cli_auth_credentials_store = "file"',
    'check_for_update_on_startup = false', `chatgpt_base_url = "${model}"`, 'web_search = "disabled"',
    '[analytics]', 'enabled = false',
    '[features]', 'apps = false', 'plugins = false', 'remote_plugin = false', 'shell_snapshot = false',
    '[model_providers.stub]', 'name = "stub"', `base_url = "${model}/v1"`, 'wire_api = "responses"', 'requires_openai_auth = false',
    `[projects."${work}"]`, 'trust_level = "trusted"', '',
  ].join('\n'))
  writeFileSync(join(folder, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'stub-not-a-key' }), { mode: 0o600 })
  return { CODEX_HOME: folder }
}

/** An agent that has just been started with [commands], its box empty and nothing asked. */
export async function openAgent(engine: PictureEngine, commands: Record<PictureEngine, string[]>): Promise<PictureAgent> {
  onlyOnNobodysMac()
  const model = await StandInModel.listen(), tmux = await isolatedTmux({ LANG: 'en_US.UTF-8' })
  const agent = new PictureAgent(engine, model, tmux)
  try {
    const work = join(tmux.root, 'work')
    mkdirSync(work)
    Object.assign(tmux.env, configure(engine, tmux.env.HOME!, work, model.base))
    // An agent on a CI machine may draw nothing until it ends.
    delete tmux.env.CI
    // As a Harness pane: no bar, and a window's own colours for a program that asks (src/lib/hostTheme.ts).
    agent.pane = await tmux.run('start-server', ';', 'set-option', '-g', 'status', 'off', ';', 'set-option', '-g', 'default-terminal', 'tmux-256color', ';',
      'set-option', '-g', 'window-style', 'bg=#181818,fg=#f5f5f5', ';',
      'new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '100', '-y', '40', '-c', work, ...commands[engine])
    await agent.rests(90_000) // a program just downloaded is looked through by macOS before its first start
    return agent
  } catch (error) {
    await agent.close()
    throw new Error(`${engine} did not open:\n${agent.seen}`, { cause: error })
  }
}

export class PictureAgent {
  pane = ''
  /** Its screen as it was last read, for a failure's log. */
  seen = ''
  constructor(readonly engine: PictureEngine, private readonly model: StandInModel, private readonly tmux: IsolatedTmux) {}

  async close(): Promise<void> {
    this.model.close()
    await this.tmux.close()
  }

  /** One look, read as the daemon reads it. */
  async look(): Promise<PictureLook & { busy: boolean }> {
    this.seen = (await exec('tmux', ['-S', this.tmux.socket, ...tmuxCaptureArgs(this.pane)], { timeout: 3_000 })).stdout
    const { screen, submission } = READERS[this.engine], { messageHold, busy } = screen.inspect(this.seen)
    return { hold: messageHold, box: submission.read(this.seen, '').pictures, busy }
  }

  /** Until no turn goes on, nothing is asked and the box is empty, seen twice. */
  async rests(ms = 20_000): Promise<void> {
    let still = 0
    await until(`${this.engine} to rest`, async () => {
      const { hold, box, busy } = await this.look()
      still = !hold && !busy && box && !box.marks.length && !box.rest ? still + 1 : 0
      return still === 2
    }, ms)
  }

  type(bytes: Uint8Array): Promise<string> {
    return this.tmux.run('send-keys', '-t', this.pane, '-H', ...Array.from(bytes, (byte) => byte.toString(16)))
  }

  /**
   * Puts the pictures at [paths] into its box as the core does (core/messagePictures.ts). With [around], which has each
   * Ctrl+V to press, what went in stays there though it was not ours, for the model to tell whose it is.
   */
  put(paths: readonly string[], around?: (press: () => Promise<unknown>) => Promise<void>): Promise<PutPictures> {
    let pressedAt = 0, marks = 0
    return putPictures(paths, READERS[this.engine].submission.policy.pictures!, {
      look: async () => {
        const look = await this.look(), now = look.box?.marks.length ?? marks
        if (now > marks) times.mark.push(performance.now() - pressedAt)
        marks = now
        return look
      },
      copy: async (path) => {
        const copy = await copyOurs(path)
        return copy.state === 'written' ? copy : { state: 'failed', reason: copy.reason }
      },
      press: async (key, allowed) => {
        if (key === 'BSpace' && around) return terminalActionNotStarted('left there to be sent')
        const press = () => { pressedAt = performance.now(); return this.tmux.run('send-keys', '-t', this.pane, key) }
        if (!allowed()) return terminalActionNotStarted('held up')
        await (around ? around(press) : press())
        return TERMINAL_ACTION_SUCCEEDED
      },
      goes: () => true,
      pressing: () => {},
    })
  }

  /** Sends what stands in its box with [words] behind: the colours of the pictures the model got with them, in their order. */
  async send(words: string): Promise<string[]> {
    const rest = async () => (await this.look()).box?.rest
    const before = await rest()
    await this.tmux.run('set-buffer', '-b', 'words', words, ';', 'paste-buffer', '-p', '-d', '-b', 'words', '-t', this.pane)
    await until('the words in the box', async () => { const now = await rest(); return !!now && now !== before }, 10_000)
    let enters = 0, enteredAt = -Infinity
    const sent = await until('the message at the model', async () => {
      // Pressed again as Harness does: an agent may take the first one for a part of the paste.
      if (enters < 3 && performance.now() - enteredAt > 4_000) {
        await sleep(300)
        await this.tmux.run('send-keys', '-t', this.pane, 'Enter')
        enters++
        enteredAt = performance.now()
      }
      return this.model.sentWith(words)
    }, 20_000)
    await this.rests()
    return coloursOf(sent)
  }
}

/** The terminal's own picture key: the picture at [path] as the app hands it over, and the daemon's own way from there. */
export async function pressPictureKey(agent: PictureAgent, path: string): Promise<unknown> {
  onlyOnNobodysMac()
  const told: Array<{ type: string; payload: Record<string, unknown> }> = []
  const stream = { runtime: { backend: 'tmux', paneId: agent.pane }, beginSnapshot: () => {}, endSnapshot: () => {},
    snapshot: async () => ({ state: 'succeeded', value: { bytes: new Uint8Array(), cols: 100, rows: 40 } }),
    writeRaw: async (bytes: Uint8Array) => { await agent.type(bytes); return TERMINAL_ACTION_SUCCEEDED }, close: async () => {} } as unknown as TerminalStreamHandle
  const session = { agentId: 'agent', sessionId: 'session', engine: agent.engine, active: true, registeredAt: Date.now(), touchedAt: Date.now(),
    runtimes: [stream.runtime], primaryRuntimeKey: `tmux:default:${agent.pane}` } as unknown as RegisteredSession
  const manager = new TerminalStreamManager({
    terminals: { openStream: async () => ({ state: 'succeeded', value: stream }) } as unknown as TerminalBackendCoordinator,
    resolveAgent: () => session, streamingAvailable: true, sendBinaryTarget: () => true,
    sendTarget: (_client, type, payload) => { told.push({ type, payload }); return true },
  })
  try {
    await manager.handleFrame('app', 'terminal_open', { requestId: 'open', protocolVersion: 3, agentId: 'agent', cols: 100, rows: 40 })
    const streamId = told.find(({ type }) => type === 'terminal_ready')!.payload.streamId as string, bytes = await readFile(path)
    await manager.handleFrame('app', 'terminal_chunked_upload_begin', { streamId, uploadKind: 'image', totalBytes: bytes.length })
    await manager.handleBinary('app', { kind: TerminalBinaryKind.imagePaste, streamId, seq: 0, compressed: false, bytes })
    return told.at(-1)
  } finally { await manager.stop() }
}

/** The clipboard tools of ours still running. */
export async function toolsLeft(): Promise<string[]> {
  const { stdout } = await exec('pgrep', ['-P', String(process.pid), '-x', 'osascript']).catch((error: { code?: number }) => {
    if (error.code === 1) return { stdout: '' } // its word for none
    throw error
  })
  return stdout.split('\n').filter(Boolean)
}
