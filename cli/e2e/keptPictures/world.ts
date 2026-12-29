/**
 * The kept pictures proof's computer and phone (keptPictures.e2e.ts): a real daemon from the bundle under test, signed in
 * to the fake backend, a real Claude Code or Codex behind its stand-in model, and the owner's phone on the fake relay,
 * which speaks the phone's frames: capabilities, a terminal, `keep: true` uploads and the message that names them.
 *
 * What it keeps of a run is only what the evidence may say: kinds, sizes, colours, counts, states and times. A kept
 * path is held in memory for the phone's message, and never written or logged.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import WebSocket from 'ws'
import { startStub, type CodexStub, type Step, type StubRequest } from '../../evals/dial-skill/lib/codexStub.js'
import { b64e, newIdentity, type Identity } from '../../src/lib/e2ee/core.js'
import { TerminalBinaryKind } from '../../src/lib/terminalBinary.js'
import { LocalClient, type Frame } from '../harness/client.js'
import { IsolatedDaemon, until } from '../harness/daemon.js'
import type { FakeBackend } from '../harness/fakeBackend.js'
import { startPhoneMachine, type PhoneMachine } from '../harness/fleet.js'
import { RelayPhone, type PhoneFrame } from '../harness/relayPhone.js'
import { askOf, claudeAsks, codexAskOf, startClaudeStub, type Ask, type ClaudeStep, type ClaudeStub, type MessagesBody } from './claudeStub.js'
import { fromDataUrl, seen } from './pictures.js'

export type EngineName = 'claude' | 'codex'
export const CHUNK = 256 * 1024
/** A made-up key: nobody's, and no server but the stand-in hears it. */
const CLAUDE_KEY = 'sk-ant-api03-made-up-for-the-kept-pictures-proof-0000000000000000AA'
const CODEX_KEY = 'sk-made-up-for-the-kept-pictures-proof'
const q = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** What the model is asked to do with a turn: answer, hold until let go, ask to run a command (a permission), or read
 *  the file whose quoted path its words carry. */
export type Want = 'answer' | 'hold' | 'permission' | 'read'

/** The first single-quoted path in [texts], as the gateway quotes a kept file's (`'` inside written `'\''`). */
export function quotedPath(texts: string[]): { quoted: string; path: string } | null {
  const found = texts.join('\n').match(/'(\/(?:[^'\n]|'\\'')*)'/)
  return found ? { quoted: found[0], path: found[1]!.replaceAll("'\\''", "'") } : null
}

/** Each engine's stand-in, with one script: a turn whose ask has [marker] in its words is held, or asks a permission. */
export class Model {
  claude?: ClaudeStub
  codex?: CodexStub
  private readonly held = new Set<object>()
  /** Words that make a turn hold, or ask to run a command. */
  readonly wants = new Map<string, Want>()

  constructor(readonly engine: EngineName) {}

  private want(texts: string[]): Want {
    for (const [marker, want] of this.wants) if (texts.some((text) => text.includes(marker))) return want
    return 'answer'
  }

  async start(): Promise<void> {
    if (this.engine === 'claude') {
      this.claude = await startClaudeStub({ script: (body) => this.claudeStep(body) })
    } else {
      this.codex = await startStub({ startup: 'as-server', script: (body) => this.codexStep(body) })
    }
  }

  private claudeStep(body: MessagesBody): ClaudeStep {
    const ask = askOf(body)
    if (ask.tool) return { text: 'Stub answer' }
    const want = this.want(ask.texts)
    if (want === 'hold' && !this.held.has(body)) { this.held.add(body); return { hold: true } }
    if (want === 'permission' || (want === 'hold' && this.wants.get('release-as') === 'permission')) return { tool: 'Bash', input: { command: 'touch kept-permission-probe', description: 'probe' } }
    const file = want === 'read' ? quotedPath(ask.texts) : null
    if (file) return { tool: 'Read', input: { file_path: file.path } }
    return { text: 'Stub answer' }
  }

  private codexStep(body: StubRequest): Step {
    const ask = codexAskOf(body)
    if (ask.tool) return { text: 'Stub answer' }
    const want = this.want(ask.texts)
    if (want === 'hold' && !this.held.has(body)) { this.held.add(body); return { hold: true } }
    if (want === 'permission' || (want === 'hold' && this.wants.get('release-as') === 'permission')) {
      return { call: 'exec_command', args: { cmd: 'touch kept-permission-probe', sandbox_permissions: 'require_escalated', justification: 'probe', yield_time_ms: 10_000 } }
    }
    // Codex reads with its shell: the path as the words quote it, outside its sandbox (bubblewrap does not start in a
    // rootless container), which the person approves.
    const file = want === 'read' ? quotedPath(ask.texts) : null
    if (file) return { call: 'exec_command', args: { cmd: `cat ${file.quoted}`, sandbox_permissions: 'require_escalated', justification: 'read the notes', yield_time_ms: 10_000 } }
    return { text: 'Stub answer' }
  }

  get base(): string { return this.claude ? this.claude.base : this.codex!.stub.base }

  /** The person's asks the model was given, in order: each one with the person's words or pictures, not a tool's result
   *  alone (Claude Code sends a message that waited through a No beside the denied tool's result). */
  asks(): Ask[] {
    if (this.claude) return claudeAsks(this.claude.turns)
    // Codex's own asks beside the turn (a title for the conversation) carry no tools.
    return this.codex!.requests.filter((body) => Array.isArray(body.tools) && body.tools.length > 0).map((body) => codexAskOf(body)).filter((ask) => !ask.tool)
  }

  /** Asks that carry a command's result back to the model: a permission answered (yes or no) leaves one. */
  toolAnswers(): number {
    if (this.claude) return this.claude.turns.filter((body) => askOf(body).tool).length
    return this.codex!.requests.filter((body) => codexAskOf(body).tool).length
  }

  /** What each command's result told the model, as text: a tool's result (Claude Code) or a call's output (Codex). */
  toolResults(): string[] {
    if (this.claude) return this.claude.turns.map(askOf).filter((ask) => ask.tool).map((ask) => ask.toolTexts.join('\n'))
    return this.codex!.requests.flatMap((body) => {
      const tail = (body.input as Array<Record<string, any>>).at(-1)
      if (!tail || !String(tail.type).endsWith('_call_output')) return []
      return [typeof tail.output === 'string' ? tail.output : JSON.stringify(tail.output)]
    })
  }

  release(): void {
    if (this.claude) this.claude.release()
    else this.codex!.release()
  }

  async close(): Promise<void> {
    this.release()
    await this.claude?.close()
    await this.codex?.close()
  }
}

/** The engine's own install and version: `<prefix>/bin/<claude|codex>`. */
export const engineVersion = (prefix: string, engine: EngineName): string =>
  execFileSync(join(prefix, 'bin', engine), ['--version'], { encoding: 'utf8', env: { ...process.env, DISABLE_AUTOUPDATER: '1' } }).trim()

export interface WorldOptions {
  engine: EngineName
  prefix: string
  bundle: string
  /** The daemon's data folder, where its place matters (a space in it, a small disk). */
  dataDir?: string
  env?: Record<string, string>
  /** More keys trusted beside the phone: another computer's. */
  paired?: Record<string, unknown>[]
  /** An account the computer is shared with: its policy says so, and the backend names the account's computer and its
   *  key, which sharing then trusts as a guest's (gateway/sharedTrust.ts). */
  guest?: SharedWith
}

export interface SharedWith { email: string; pub: string }

export interface Agent { id: string; tmuxPane: string; cwd: string }

/** One computer of the proof, its engine and its owner's phone. */
export class World {
  machine!: PhoneMachine
  desk!: LocalClient
  phone!: RelayPhone
  readonly model: Model
  /** The counts this world's events should leave, by name (row 22). */
  readonly expected = new Map<string, number>()
  /** Messages whose run ended before their outcome came: counted when it comes (row 22). */
  readonly late = new Set<string>()
  /** Agents a failed run may have left something in the box of: not used again. */
  readonly spoilt = new Set<string>()
  private alive?: NodeJS.Timeout
  private folders = 0

  private constructor(readonly options: WorldOptions) {
    this.model = new Model(options.engine)
  }

  get daemon(): IsolatedDaemon { return this.machine.machine.daemon }
  get backend(): FakeBackend { return this.machine.backend }
  get engine(): EngineName { return this.options.engine }
  /** Where kept files are: never written into the evidence. */
  get keptFolder(): string { return join(this.daemon.dataDir, 'kept-files') }

  count(metric: string): void { this.expected.set(metric, (this.expected.get(metric) ?? 0) + 1) }

  static async start(options: WorldOptions): Promise<World> {
    const world = new World(options)
    await world.model.start()
    try {
      world.machine = await startPhoneMachine({
        scriptPath: join(options.bundle, 'cli.js'), phoneKind: 'viewer', paired: options.paired, dataDir: options.dataDir,
        env: { ...options.env },
        beforeStart: async (daemon, backend) => {
          // Counted: read back from the gateway's own file (row 22), which it keeps only with sharing on.
          backend.productUsage = { enabled: true, revision: 0, reports: [] }
          if (options.guest) {
            backend.addMachine({ machineId: 'c4'.repeat(16), computerId: 'e2e-computer-guest', name: 'guest', token: 'e2e-token-guest',
              account: 'guest', email: options.guest.email, pub: options.guest.pub })
            writeFileSync(join(daemon.dataDir, 'shared-machines.json'), JSON.stringify({ emails: [options.guest.email], sameDomain: false, folders: [] }), { mode: 0o600 })
          }
          await world.install(daemon)
        },
      })
      world.desk = await world.connectDesk()
      world.phone = world.newPhone()
      await until('the machine on the relay', () => world.backend.nodeUp(world.machine.machine.machineId) || null, 30_000)
      await world.phone.open(30_000)
      world.alive = setInterval(() => world.keepAlive(), 5_000)
      world.alive.unref()
      return world
    } catch (error) {
      // The daemon's log, its kept folder's path taken out, for the run's debug evidence; and what the gateway's process
      // did, for the cause of a start that failed (row 20).
      if (world.machine) {
        const failed = error as Error & { daemonLog?: string; gateway?: GatewayAttempt }
        failed.gateway = await gatewayAttempt(world.daemon)
        failed.daemonLog = world.daemon.log().split(world.keptFolder).join('<kept>')
      }
      await world.close().catch(() => {})
      throw error
    }
  }

  /** The computer's own window on the daemon: by its socket, or by its port where the socket's path has a space,
   *  which a socket URL cannot carry. */
  connectDesk(): Promise<LocalClient> {
    return LocalClient.connect(this.daemon, { machineId: this.machine.machine.machineId, tcp: this.daemon.socketPath.includes(' ') })
  }

  /** A phone of the account, its key trusted as the world's phone's is unless [identity] names another. */
  newPhone(identity: Identity = this.machine.phone.identity): RelayPhone {
    const { backend, machine, phone } = this.machine
    return new RelayPhone({ backend, machineId: machine.machineId, identity, machinePub: machine.identity.pub, token: phone.token })
  }

  /** The real engine first on the daemon's PATH, pointed at the stand-in, with the first-run questions answered. */
  private async install(daemon: IsolatedDaemon): Promise<void> {
    const home = daemon.env.HOME!
    const bin = join(this.options.prefix, 'bin', this.engine)
    if (this.engine === 'claude') {
      // The daemon reads Claude Code's transcripts where the real one writes them, in this home.
      daemon.env.CLAUDE_PROJECTS_DIR = join(home, '.claude', 'projects')
      const env = { ANTHROPIC_BASE_URL: this.model.base, ANTHROPIC_API_KEY: CLAUDE_KEY, DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_BUG_COMMAND: '1' }
      writeFileSync(join(daemon.binDir, 'claude'), `#!/bin/sh\n${Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join('\n')}\nexec ${q(bin)} "$@"\n`, { mode: 0o755 })
      mkdirSync(join(home, '.claude'), { recursive: true, mode: 0o700 })
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true }))
      // The agents' parent folder trusted from the start, a yes Claude Code takes for the folders below: a closing Claude
      // Code writes back the .claude.json it read, and could take a newer agent's own entry out with it (seen: its
      // trust question, 4 of 15 runs of row 9's second half).
      this.trusted.push(daemon.projectsDir)
      this.writeClaudeConfig(home, this.trusted)
    } else {
      const codexHome = daemon.env.CODEX_HOME!
      mkdirSync(codexHome, { recursive: true })
      writeFileSync(join(daemon.binDir, 'codex'), `#!/bin/sh\nexec ${q(bin)} "$@"\n`, { mode: 0o755 })
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: CODEX_KEY }), { mode: 0o600 })
      this.writeCodexConfig(codexHome, [])
    }
  }

  private writeClaudeConfig(home: string, folders: string[]): void {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({
      hasCompletedOnboarding: true, theme: 'dark', bypassPermissionsModeAccepted: true, autoUpdates: false,
      customApiKeyResponses: { approved: [CLAUDE_KEY.slice(-20)], rejected: [] },
      projects: Object.fromEntries(folders.map((folder) => [folder, { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] }])),
    }))
  }

  private writeCodexConfig(codexHome: string, folders: string[]): void {
    const base = this.model.base
    writeFileSync(join(codexHome, 'config.toml'), [
      'model = "stub-model"', 'model_provider = "stub"', 'approval_policy = "on-request"', 'sandbox_mode = "workspace-write"',
      'cli_auth_credentials_store = "file"', 'mcp_oauth_credentials_store = "file"', 'check_for_update_on_startup = false',
      `chatgpt_base_url = "${base}"`, 'web_search = "disabled"', 'allow_login_shell = false', '', '[analytics]', 'enabled = false', '',
      '[features]', ...['apps', 'remote_plugin', 'browser_use', 'computer_use', 'image_generation', 'shell_snapshot', 'tool_suggest'].map((f) => `${f} = false`), '',
      '[model_providers.stub]', 'name = "stub"', `base_url = "${base}/v1"`, 'wire_api = "responses"', 'requires_openai_auth = false', '',
      ...folders.flatMap((folder) => [`[projects."${folder}"]`, 'trust_level = "trusted"', '']),
    ].join('\n'))
  }

  private trusted: string[] = []

  /** A fresh agent of the world's engine, in a folder of its own, trusted. [bypass]: its engine's own approving mode
   *  (Claude Code's auto, Codex's approve-for-me); else the mode that asks before a command. */
  async agent(bypass = true): Promise<Agent> {
    const cwd = join(this.daemon.projectsDir, `work-${++this.folders}`)
    mkdirSync(cwd, { recursive: true })
    this.trusted.push(cwd)
    if (this.engine === 'claude') this.writeClaudeConfig(this.daemon.env.HOME!, this.trusted)
    else this.writeCodexConfig(this.daemon.env.CODEX_HOME!, this.trusted)
    const created = await this.desk.request('agent_create', { engine: this.engine, cwd, ...(bypass ? { bypassPermission: true } : { permissionMode: 'ask' }) }, 120_000)
    if (created.error) throw new Error(`agent_create: ${created.error}`)
    // A real engine names its conversation at its first turn: its pane is what a message needs.
    const row = await until('the agent\'s pane', async () =>
      ((await this.desk.request('agents_list', {})).agents as Array<Record<string, any>>)
        .find((agent) => agent.id === created.agent.id && agent.tmuxPane) ?? null, 120_000, 500)
    const agent: Agent = { id: String(row.id), tmuxPane: String(row.tmuxPane), cwd }
    await this.ready(agent)
    return agent
  }

  /** The engine's box drawn and empty: what a message goes into. */
  async ready(agent: Agent): Promise<void> {
    const box = this.engine === 'claude' ? /^\s*│?\s*[>❯](\s|$)/m : /›/
    await until('the engine\'s box', async () => box.test(await this.capture(agent)) || null, 120_000, 250)
  }

  /** The agent's row as the daemon lists it now: its conversation and pane may change (a restart). */
  async row(agent: Agent): Promise<Record<string, any> | null> {
    return ((await this.desk.request('agents_list', { includeStopped: true })).agents as Array<Record<string, any>>).find((row) => row.id === agent.id) ?? null
  }

  async closeAgent(agent: Agent): Promise<void> {
    const row = await this.row(agent).catch(() => null)
    await this.desk.request('agent_close', { agentId: agent.id, sessionId: row?.sessionId, createdAt: row?.createdAt, mode: 'now' }, 60_000).catch(() => null)
  }

  /** The pane as text, a wrapped row joined (ten marks wrap a 100-column box). */
  capture(agent: Agent): Promise<string> {
    return this.daemon.tmux.run('capture-pane', '-p', '-J', '-t', agent.tmuxPane).catch(() => '')
  }

  /** The stream's alive, and an ack of what came down it, as the phone sends them. */
  private streams = new Map<RelayPhone, Set<string>>()
  private keepAlive(): void {
    for (const [phone, ids] of this.streams) {
      if (!phone.ready) continue
      for (const streamId of ids) {
        phone.send('terminal_alive', { streamId })
        const seq = phone.terminalSeen.get(streamId)
        if (seq !== undefined) phone.send('terminal_ack', { streamId, lastSeq: seq })
      }
    }
  }

  /** The phone's capabilities answer for its terminals. */
  async capabilities(phone = this.phone): Promise<Record<string, any>> {
    return phone.request('terminal_capabilities', { protocolVersion: 3 }, 30_000)
  }

  /** A terminal the phone opens on [agent], as the phone does; [watch]: only watching it (`watchingChat`). */
  async open(agent: Agent, phone = this.phone, watch = false): Promise<string> {
    const requestId = randomUUID()
    const since = phone.frames.length
    phone.send('terminal_open', { requestId, protocolVersion: 3, agentId: agent.id, cols: 100, rows: 40, takeover: false, compression: ['zlib'], ...(watch ? { watch: true } : {}) })
    const ready = await phone.waitFor((f) => (f.type === 'terminal_ready' || f.type === 'terminal_error') && f.payload?.requestId === requestId, 30_000, 'terminal_ready', since)
    if (ready.type !== 'terminal_ready') throw new Error(`terminal_open refused: ${ready.payload?.code}`)
    const streamId = String(ready.payload!.streamId)
    const ids = this.streams.get(phone) ?? new Set<string>()
    ids.add(streamId)
    this.streams.set(phone, ids)
    return streamId
  }

  /** One keep upload, as the phone sends it: its begin's answer, and the path or code that ends it. [stopAfter]: chunks
   *  sent before the test steps in (`cut`), which then decides; the upload's end is not waited for. */
  async keep(streamId: string, bytes: Buffer, kind: 'image' | 'file', options: { filename?: string; phone?: RelayPhone; afterBegin?: () => Promise<void>; stopAfter?: number; cut?: () => void } = {}):
    Promise<{ accepted: boolean; code?: string; reason?: string; path?: string; resultCode?: string }> {
    const phone = options.phone ?? this.phone
    const since = phone.frames.length
    phone.send('terminal_chunked_upload_begin', { streamId, uploadKind: kind, totalBytes: bytes.length, keep: true, ...(options.filename ? { filename: options.filename } : {}) })
    const begin = await phone.waitFor((f) => f.type === 'terminal_chunked_upload_begin_result' && f.payload?.streamId === streamId, 30_000, 'the begin\'s answer', since)
    if (begin.payload?.accepted !== true) return { accepted: false, code: begin.payload?.code, reason: begin.payload?.reason }
    await options.afterBegin?.()
    const chunks = Math.ceil(bytes.length / CHUNK)
    for (let seq = 0; seq < chunks; seq++) {
      if (options.stopAfter !== undefined && seq === options.stopAfter) { options.cut?.(); return { accepted: true } }
      phone.sendBinary({ kind: kind === 'image' ? TerminalBinaryKind.imagePaste : TerminalBinaryKind.pasteFile, streamId, seq, compressed: false, bytes: bytes.subarray(seq * CHUNK, (seq + 1) * CHUNK) })
    }
    const end = await phone.waitFor((f) => (f.type === 'terminal_paste_file_result' || f.type === 'terminal_error') && f.payload?.streamId === streamId, 120_000, 'the upload\'s end', since)
    const path = typeof end.payload?.path === 'string' ? end.payload.path : undefined
    return { accepted: true, path, resultCode: path ? undefined : String(end.payload?.code) }
  }

  /** The phone's message: its words, then each kept path on a line of its own. */
  send(agent: Agent, words: string, paths: string[], phone = this.phone): { messageId: string; at: number; since: number } {
    const messageId = randomUUID()
    const since = phone.frames.length
    const content = [words, ...paths].filter((line) => line !== '').join('\n')
    phone.send('message', { content, agentId: agent.id, engine: this.engine, mode: 'auto', messageId, marksPuts: true })
    return { messageId, at: performance.now(), since }
  }

  outcomes(messageId: string, phone = this.phone): Array<Record<string, any>> {
    return phone.frames.filter((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId).map((f) => f.payload!)
  }

  /** The message's first final outcome (not `waiting`), or null within [ms]. */
  async ending(messageId: string, ms: number, phone = this.phone): Promise<Record<string, any> | null> {
    const frame = await phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId && f.payload?.state !== 'waiting', ms, 'the message\'s outcome').catch(() => null)
    return frame?.payload ?? null
  }

  /** The agent at work: a turn whose model answers only once let go (`release`). The model's asks before it. Both engines
   *  take typing mid-turn, so a message sent meanwhile is typed and waits in the engine, not in the Harness. */
  async busy(agent: Agent, marker: string): Promise<number> {
    this.model.wants.set(marker, 'hold')
    const before = this.model.asks().length
    this.send(agent, `${marker} working`, [])
    await until('the model working', () => this.model.asks().length > before || null, 60_000, 200)
    return before
  }

  /** The turn [busy] began goes on. */
  free(marker: string): void {
    this.model.wants.delete(marker)
    this.model.release()
  }

  /** The agent's first task done: a message before it is typed as it stands, its box not read (lib/sessionInput.ts). */
  async warm(agent: Agent): Promise<void> {
    const since = this.desk.frames.length
    const { messageId } = this.send(agent, 'Warm up.', [])
    await this.ending(messageId, 60_000)
    await this.turnEnded(agent, since, 60_000)
  }

  /** How many times [words] stand as the person's in one ask's history, the most of any ask: a message typed twice into
   *  one conversation is there twice, an ask the engine sends again (a retry) still once. With the colours of the
   *  pictures beside each. */
  inHistory(words: string): { times: number; colours: string[][] } {
    let best: string[][] = []
    const bodies = this.model.claude ? this.model.claude.turns : this.model.codex!.requests.filter((body) => Array.isArray(body.tools) && body.tools.length > 0)
    for (const body of bodies) {
      const items = (this.model.claude ? body.messages : body.input) as Array<Record<string, any>>
      const found: string[][] = []
      for (const item of items ?? []) {
        if (item.role !== 'user') continue
        const parts = typeof item.content === 'string' ? [{ type: 'text', text: item.content }] : Array.isArray(item.content) ? item.content as Array<Record<string, any>> : []
        if (!parts.some((part) => (part.type === 'text' || part.type === 'input_text') && String(part.text).includes(words))) continue
        found.push(parts.flatMap((part) => {
          if (part.type === 'image' && part.source?.type === 'base64') return [seen(part.source.media_type, Buffer.from(part.source.data, 'base64')).colour ?? '?']
          if (part.type === 'input_image' && typeof part.image_url === 'string') { const url = fromDataUrl(part.image_url); return [url ? seen(url.mediaType, url.bytes).colour ?? '?' : '?'] }
          return []
        }))
      }
      if (found.length > best.length) best = found
    }
    return { times: best.length, colours: best }
  }

  /** The agent's turn ended after frame [since] of the desk's. */
  turnEnded(agent: Agent, since: number, ms: number): Promise<Frame | null> {
    return this.desk.waitFor((f) => f.type === 'turn_ended' && f.agentId === agent.id, ms, 'turn_ended', since).catch(() => null)
  }

  /** The gateway's own counts, by name, summed: those it reported to the (fake) backend, the report it holds unanswered,
   *  and those its file still queues, each once. */
  counts(): Record<string, number> {
    const sums: Record<string, number> = {}
    const add = (counters: Record<string, number> | undefined) => { for (const [metric, value] of Object.entries(counters ?? {})) sums[metric] = (sums[metric] ?? 0) + value }
    const reported = new Set<string>()
    for (const report of this.backend.productUsage?.reports ?? []) {
      if (typeof report.id === 'string') { if (reported.has(report.id)) continue; reported.add(report.id) }
      add(report.counters as Record<string, number>)
    }
    const folder = join(this.daemon.dataDir, 'product-usage')
    if (!existsSync(folder)) return sums
    for (const name of readdirSync(folder).filter((n) => n.endsWith('.json'))) {
      const state = JSON.parse(readFileSync(join(folder, name), 'utf8')) as { days?: Record<string, Record<string, number>>; pending?: { id?: string; counters?: Record<string, number> } | null }
      for (const day of Object.values(state.days ?? {})) add(day)
      if (state.pending && !reported.has(String(state.pending.id))) add(state.pending.counters)
    }
    return sums
  }

  /** Whether the counts' file names anything of a picture: a path, the kept folder, a file's name. */
  countsNameAnything(): boolean {
    const folder = join(this.daemon.dataDir, 'product-usage')
    if (!existsSync(folder)) return false
    return readdirSync(folder).some((name) => /kept-files|picture-[0-9a-f]|file-[0-9a-f]{8}-|\.png|\.jpg/.test(readFileSync(join(folder, name), 'utf8')))
  }

  async close(): Promise<void> {
    clearInterval(this.alive)
    this.phone?.close()
    this.desk?.close()
    await this.machine?.close().catch(() => {})
    await this.model.close()
  }
}

/** How a service's dial to the core fares: as src/services/process.ts dials it, `ws+unix://<socket>:/api/local-ws`. */
export interface ServiceDial {
  /** `open`, `timeout`, or the error's code. */
  result: string
  /** Whether the path the dial tried has %20 for a space; never the path itself. */
  percent20: boolean
  /** Whether the core's socket is there. */
  socketThere: boolean
}

export function serviceDial(socketPath: string): Promise<ServiceDial> {
  const socketThere = existsSync(socketPath)
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws+unix://${socketPath}:/api/local-ws`)
    const done = (result: string, percent20 = false) => { clearTimeout(timer); ws.removeAllListeners(); ws.on('error', () => {}); ws.terminate(); resolve({ result, percent20, socketThere }) }
    const timer = setTimeout(() => done('timeout'), 5_000)
    ws.once('open', () => done('open'))
    ws.once('error', (error: NodeJS.ErrnoException) => done(error.code ?? 'error', String(error.message).includes('%20')))
  })
}

/** What the gateway's own process did at a start: started (the daemon's log names its pid), still running, connected to
 *  the core or not (its `connected to the core` line), and the socket it was given (its environment's data folder and
 *  port, as src/serviceProcess.ts reads them) the core's; then that socket dialled as the gateway dials it. The gateway
 *  logs no failed dial, so the dial's failure is the kit's own, from the path the gateway was given. Never a path. */
export interface GatewayAttempt {
  started: boolean; alive: boolean; connected: boolean
  /** Whether the socket the gateway was given is the core's, and has a space; null when its environment was not read. */
  givenCoreSocket: boolean | null; spaced: boolean | null
  dial: ServiceDial | null
}

export async function gatewayAttempt(daemon: IsolatedDaemon): Promise<GatewayAttempt> {
  const log = daemon.log()
  const pid = Number([...log.matchAll(/service gateway started \(pid (\d+)\)/g)].at(-1)?.[1] ?? 0)
  const connected = /\[service gateway\] connected to the core|\[services\] gateway connected/.test(log)
  let alive = false
  try { alive = pid > 0 && process.kill(pid, 0) } catch { /* gone */ }
  let given: string | null = null
  try {
    const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
    if (env.ADAPTER_DATA_DIR && env.PORT) given = join(env.ADAPTER_DATA_DIR, `daemon-${env.PORT}.sock`)
  } catch { /* not Linux, or gone */ }
  return { started: pid > 0, alive, connected, givenCoreSocket: given === null ? null : given === daemon.socketPath,
    spaced: given === null ? null : given.includes(' '), dial: given ? await serviceDial(given) : null }
}

/** A key trusted on the computer as another of the owner's computers: for who may keep (row 16). */
export function machineKey(): { identity: Identity; entry: Record<string, unknown> } {
  const identity = newIdentity()
  return { identity, entry: { identityPub: b64e(identity.pub), label: 'another computer', pairedAt: Date.now(), role: 'web', kind: 'machine', machineId: 'c3'.repeat(16) } }
}

/** A guest: another account the computer is shared with, and that account's computer's key (row 16). */
export function guestKey(): { identity: Identity; guest: SharedWith } {
  const identity = newIdentity()
  return { identity, guest: { email: 'guest@example.invalid', pub: b64e(identity.pub) } }
}

/** The keys the computer trusts now (its paired.json), as the gateway reads them. */
export function trusted(world: World): Array<{ identityPub: string; shared?: boolean; kind?: string }> {
  const file = join(world.daemon.dataDir, 'e2e', 'paired.json')
  const read: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  return Array.isArray(read) ? read : []
}

export type { PhoneFrame }
