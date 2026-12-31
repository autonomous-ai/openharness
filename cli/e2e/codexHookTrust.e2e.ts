/**
 * Real Codex against the Harness Codex plugin, as Harness installs it (#4853). Codex 0.173 started hashing a hook field
 * Harness set (`onFailure`) and refused every hook of the plugin for six days, unseen (#4782): the unit tests and the
 * rest of the e2e suite use a fake `codex`, which cannot see a change in how a real Codex trusts a plugin's hooks.
 *
 * One case per Codex install (CODEX_TRUST_CODEX), each on a daemon started from the CLI bundle under test
 * (CODEX_TRUST_BUNDLE) with a fake dial, the eval's stub model on 127.0.0.1 and a dummy key. The daemon installs and
 * trusts the plugin itself; a real Codex TUI then runs one turn, and the case passes only on positive evidence: the
 * SessionStart hook's line in the model's first request, the PermissionRequest hook's ask and the Stop hook's nudge at
 * the devices, and no hook review dialog and no "Hook failed" over the session. Evidence goes to
 * CODEX_TRUST_OUT/<install>/, with no hash values and no words but the stub's.
 *
 * And per install, the hooks Harness writes into Codex's own home (hooks.json), for each way that home is reached: a
 * plain `~/.codex`, one that is a link, one under a linked home, and one CODEX_HOME names. Codex keys its trust by the
 * path as it spells it, which differs between them (#6488). Codex is asked for its list; no turn runs.
 *
 * It runs in a container with no network, through codexHookTrust/run.sh: weekly and by hand on GitHub
 * (.github/workflows/codex-hook-trust.yml), and with Podman on a Mac. PR CI's linux-e2e and the nightly leave it out
 * (scripts/ci-plan.py LINUX_E2E_NEVER, vitest.e2e.ci.config.ts); with its variables unset it is one skipped case.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { startStub, type CodexStub, type Step, type StubRequest } from '../evals/dial-skill/lib/codexStub.js'
import { installOutcome, IsolatedDaemon, until } from './harness/daemon.js'
import { killServer } from '../src/testing/spawnedRuns.js'
import { Desk } from './harness/desk.js'

const BUNDLE = process.env.CODEX_TRUST_BUNDLE
const CODEX = process.env.CODEX_TRUST_CODEX
const OUT = process.env.CODEX_TRUST_OUT
const MIN = 60_000

// The stub's fixed words: the person's prompt, the command the model asks to run, and its answer.
const PROMPT = 'hook trust probe'
const COMMAND = 'touch hook-trust-probe'
const ANSWER = 'Stub answer'

const REVIEW = /need(s)? review/i
// What Codex 0.173+ says of a hook it refuses, in the pane and in the session's rollout.
const HOOK_FAILED = /Hook failed|hook approval required|plugin contents changed/i
// Codex's approval dialog for a command (0.172.0 and later): the question, or its first option.
const APPROVAL = /Would you like to run the following command|Yes, proceed/
const PLUGIN = /\[device\] codex plugin · codex · (set up|updated|failed|untrusted|skipped|left)/
const STOP = /\[device\] nudge · codex · /
const ASKED = '[observed] waiting prompt · shown'

/** The person's message: the one that holds the prompt. */
const isPrompt = (item: Record<string, unknown>): boolean =>
  item.type === 'message' && item.role === 'user' && JSON.stringify(item.content).includes(PROMPT)

/** Run the command first, asking to run it outside Codex's sandbox, which under `on-request` Codex asks the person
 *  about; once its output is back, answer. One stub serves the whole turn. */
function script(body: StubRequest): Step {
  const since = body.input.slice(body.input.findLastIndex(isPrompt) + 1)
  if (since.some((item) => String(item.type).endsWith('_call_output'))) return { text: ANSWER }
  return { call: 'exec_command', args: { cmd: COMMAND, sandbox_permissions: 'require_escalated', justification: PROMPT, yield_time_ms: 10_000 } }
}

/** Every string in a request's input, at any depth, as the model reads it. */
const textsIn = (value: unknown): string[] =>
  typeof value === 'string' ? [value]
    : Array.isArray(value) ? value.flatMap(textsIn)
      : value !== null && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []

/** Whether the start hook's line reached the model in a request's input. Text against text: the input's JSON writes a
 *  quotation mark or a line break escaped, where the hook's line has it plain (#6357). */
export const startLineIn = (input: unknown, line: string): boolean => textsIn(input).some((text) => text.includes(line))

const versionOf = (install: string): string => execFileSync(join(install, 'bin', 'codex'), ['--version'], { encoding: 'utf8' }).trim()
const q = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** Whether the container reaches the network: a connect to a public address must fail within 5 s. Checked in each case,
 *  never in a hook: a hook that throws leaves its cases skipped, and the summary would not say why. */
function networkCheck(): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '1.1.1.1', port: 443 })
    socket.setTimeout(5_000)
    socket.once('connect', () => {
      socket.destroy()
      reject(new Error('the container reaches the network; run it through run.sh (--network none)'))
    })
    socket.once('timeout', () => { socket.destroy(); resolve('timed out after 5 s') })
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message))
  })
}

class Case {
  readonly reasons: string[] = []
  readonly out: string
  readonly sock: string
  private reviews = 0
  stub?: CodexStub
  daemon?: IsolatedDaemon
  desk?: Desk

  constructor(readonly install: string) {
    this.out = join(OUT!, basename(install))
    mkdirSync(join(this.out, 'panes'), { recursive: true })
    // Its own tmux server, never the daemon's: a Codex in a Harness pane is Harness's agent, and its ask is dropped.
    this.sock = join(mkdtempSync('/tmp/cht-'), 's')
  }

  evidence(line: string): void {
    const text = `${new Date().toISOString()} ${line}`
    appendFileSync(join(this.out, 'evidence.log'), `${text}\n`)
    console.log(`[${basename(this.install)}] ${text}`)
  }

  fail(reason: string): void {
    if (!this.reasons.includes(reason)) this.reasons.push(reason)
  }

  /** Ends the case now: the rest cannot run without this step. */
  stop(reason: string): never {
    this.fail(reason)
    throw new Error(this.reasons.join(' · '))
  }

  tmux(...args: string[]): string {
    return execFileSync('tmux', ['-S', this.sock, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TERM: 'xterm-256color' } })
  }

  pane(): string {
    try { return this.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', 'codex') } catch { return '' }
  }

  snap(label: string): string {
    const file = `panes/${label}.txt`
    writeFileSync(join(this.out, file), this.pane())
    return file
  }

  log(from = 0): string[] {
    return this.daemon!.log().slice(from).split('\n')
  }

  /** A hook review dialog: snapped, closed with Escape (nothing approved) and counted. */
  async closeReview(): Promise<boolean> {
    if (!REVIEW.test(this.pane())) return false
    const file = this.snap(`review-${++this.reviews}`)
    const open = (): boolean => /need(s)? review|Turn hooks on or off|esc back|esc close|Lifecycle hooks/.test(this.pane())
    for (let i = 0; i < 8 && open(); i++) {
      this.tmux('send-keys', '-t', 'codex', 'Escape')
      await until('the review closed', () => !open() || null, 2_000, 100).catch(() => null)
    }
    this.evidence(`hook review dialog shown (${file}); closed with Escape, nothing approved`)
    this.fail('hooks need review')
    return true
  }

  /** Waits for [probe], closing any review dialog meanwhile; null when [ms] passed. */
  async watch<T>(what: string, probe: () => T | null | undefined | false, ms: number): Promise<T | null> {
    return until(what, async () => (await this.closeReview()) ? null : probe(), ms, 250).catch(() => null)
  }

  async setUp(): Promise<{ work: string; env: Record<string, string> }> {
    this.stub = await startStub({ startup: 'as-server', script })
    const d = this.daemon = await IsolatedDaemon.create({ scriptPath: join(BUNDLE!, 'cli.js'), env: { CABLE_DISABLE: 'false' } })
    writeFileSync(join(d.binDir, 'codex'), `#!/bin/sh\nexec ${q(join(this.install, 'bin', 'codex'))} "$@"\n`, { mode: 0o755 })
    const codexHome = d.env.CODEX_HOME!
    mkdirSync(codexHome, { recursive: true })
    const work = join(d.projectsDir, 'work')
    mkdirSync(work, { recursive: true })
    const base = this.stub.stub.base
    // As the 2026-12-07 rig ran it, but asking for the stub's command (so the plugin's PermissionRequest hook runs):
    // `on-request` asks for a command the model wants run outside the sandbox. `untrusted` would ask for any command,
    // but Codex refuses any command on it, `codex plugin marketplace add` too ("no longer supported"). The command runs
    // outside Codex's sandbox once approved, so it never needs one in an unprivileged container.
    writeFileSync(join(codexHome, 'config.toml'), [
      'model = "stub-model"', 'model_provider = "stub"', 'approval_policy = "on-request"', 'sandbox_mode = "workspace-write"',
      'cli_auth_credentials_store = "file"', 'mcp_oauth_credentials_store = "file"', 'check_for_update_on_startup = false',
      `chatgpt_base_url = "${base}"`, 'web_search = "disabled"', 'allow_login_shell = false', '', '[analytics]', 'enabled = false', '',
      '[features]',
      ...['apps', 'remote_plugin', 'browser_use', 'browser_use_external', 'computer_use', 'image_generation', 'in_app_browser',
        'shell_snapshot', 'skill_mcp_dependency_install', 'tool_suggest', 'secret_auth_storage'].map((f) => `${f} = false`),
      'plugins = true', 'daemon_auto_start = true', '', '[model_providers.stub]', 'name = "stub"', `base_url = "${base}/v1"`,
      'wire_api = "responses"', 'requires_openai_auth = false', '', `[projects."${work}"]`, 'trust_level = "trusted"', '',
    ].join('\n'))
    writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-dummy-not-a-key' }), { mode: 0o600 })
    const dials = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = dials
    writeFileSync(dials, '[]')
    this.desk = new Desk(dials)
    await d.start()
    const dial = await this.desk.plug('E2E-A', 'e2:e0:00:00:00:0a')
    await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')
    // The launcher the plugin's hooks call, as the installer writes it. Everything else is the daemon's own.
    const bin = join(d.env.HOME!, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec ${q(process.execPath)} ${q(join(BUNDLE!, 'cli.js'))} "$@"\n`, { mode: 0o755 })
    this.evidence('daemon started, dial attached')

    const plugin = await until('the plugin', () => this.log().find((l) => PLUGIN.test(l)), 3 * MIN, 500).catch(() => null)
    const word = plugin ? PLUGIN.exec(plugin)![1]! : `none within ${3 * MIN / 1000} s`
    this.evidence(`plugin: ${plugin?.trim() ?? word}`)
    if (word !== 'set up') this.stop(`plugin not set up (${word})`)

    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(d.env).filter(([k, v]) => v !== undefined && !k.startsWith('TMUX')) as [string, string][]),
      PATH: `${join(this.install, 'bin')}:${bin}:${d.env.PATH}`, TERM: 'xterm-256color',
    }
    return { work, env }
  }

  /** The line this bundle's own start hook prints: an older CLI's line may differ from this checkout's. */
  async startLine(work: string, env: Record<string, string>): Promise<string | null> {
    const line = await until('the start line', () => {
      const run = spawnSync(process.execPath, [join(BUNDLE!, 'cli.js'), 'device', 'codex', 'start'],
        { input: JSON.stringify({ cwd: work }), env, encoding: 'utf8', timeout: 10_000 })
      const context = (JSON.parse(run.stdout || 'null') as { hookSpecificOutput?: { additionalContext?: unknown } } | null)
        ?.hookSpecificOutput?.additionalContext
      return typeof context === 'string' && context !== '' ? context : null
    }, MIN, 1_000).catch(() => null)
    this.evidence(line ? 'the bundle\'s start hook prints its line' : 'the bundle\'s start hook printed nothing within 60 s')
    return line
  }

  async openTui(work: string, env: Record<string, string>): Promise<void> {
    const launch = join(this.sock, '..', 'codex.sh')
    writeFileSync(launch, `#!/bin/sh\n${Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join('\n')}\ncd ${q(work)}\nexec codex\n`, { mode: 0o755 })
    this.tmux('new-session', '-d', '-s', 'codex', '-x', '200', '-y', '50', launch)
    const open = await until('the composer', () => /Ask Codex|›/.test(this.pane()) || null, 90_000, 250).catch(() => null)
    if (!open) {
      this.snap('open-failed')
      throw new Error('the Codex TUI did not open within 90 s (panes/open-failed.txt)')
    }
    this.evidence(`TUI open: ${versionOf(this.install)}`)
  }

  /** Types the prompt and presses Enter until the stub's first request arrives; the number of requests before it. */
  async prompt(): Promise<number> {
    const before = this.stub!.requests.length
    await this.closeReview()
    this.tmux('send-keys', '-t', 'codex', '-l', PROMPT)
    await this.watch('the prompt typed', () => this.pane().includes(PROMPT), 30_000)
    for (let i = 0; i < 10 && this.stub!.requests.length === before; i++) {
      if (await this.closeReview() && !this.pane().includes(PROMPT)) this.tmux('send-keys', '-t', 'codex', '-l', PROMPT)
      this.tmux('send-keys', '-t', 'codex', 'Enter')
      await until('the stub\'s request', () => this.stub!.requests.length > before || null, 3_000, 100).catch(() => null)
    }
    if (this.stub!.requests.length === before) {
      this.evidence(`the prompt never reached the stub (${this.snap('prompt-failed')})`)
      this.stop('no start line in the first request')
    }
    this.evidence(`prompt sent ("${PROMPT}"), stub request #${before + 1}`)
    return before
  }

  rolloutFailures(): number {
    const root = join(this.daemon!.env.CODEX_HOME!, 'sessions')
    if (!existsSync(root)) return 0
    let found = 0
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      found += readFileSync(join(entry.parentPath, entry.name), 'utf8').split('\n').filter((l) => HOOK_FAILED.test(l)).length
    }
    return found
  }

  async turn(work: string, env: Record<string, string>): Promise<void> {
    const expected = await this.startLine(work, env)
    await this.openTui(work, env)
    const from = this.daemon!.log().length
    const at = await this.prompt()

    // start: the SessionStart hook's line reached the model.
    const started = expected !== null && startLineIn(this.stub!.requests[at]!.input, expected)
    this.evidence(`start line in the first request: ${started ? 'yes' : 'no'}`)
    if (!started) this.fail('no start line in the first request')

    // asked: the plugin's PermissionRequest hook runs before Codex shows its approval dialog.
    const dialog = await this.watch('the approval dialog', () => APPROVAL.test(this.pane()), MIN)
    if (dialog) {
      this.evidence(`approval dialog shown (${this.snap('approval')})`)
      const asked = await this.watch('the ask at the devices', () => this.log(from).find((l) => l.includes(ASKED)), 30_000)
      this.evidence(`asked at the devices: ${asked?.trim() ?? 'none within 30 s'}`)
      if (!asked) this.fail('no ask at the devices')
      // The first option, "Yes, proceed", is selected: the command runs in the work folder.
      this.tmux('send-keys', '-t', 'codex', 'Enter')
    } else {
      this.evidence(`approval dialog: none within 60 s (${this.snap('no-approval')})`)
      this.fail('no approval dialog')
    }

    const answered = await this.watch('the answer', () => this.pane().includes(ANSWER), MIN)
    this.evidence(`answer in the pane: ${answered ? 'yes' : 'none within 60 s'}`)
    if (!answered) this.fail('no answer')

    const stopped = await this.watch('the Stop at the devices', () => this.log(from).find((l) => STOP.test(l)), MIN)
    this.evidence(`Stop at the devices: ${stopped?.trim() ?? 'none within 60 s'}`)
    if (!stopped) this.fail('no Stop at the devices')

    await this.watch('a review dialog', () => false, 20_000)
    this.evidence(`hook review dialogs over the session: ${this.reviews} (watched 20 s after the turn)`)
    const inPane = this.pane().split('\n').filter((l) => HOOK_FAILED.test(l)).length
    const inRollouts = this.rolloutFailures()
    this.evidence(`hook failures: pane ${inPane} · rollouts ${inRollouts}`)
    if (inPane + inRollouts > 0) this.fail('Hook failed')
    this.snap('turn')
  }

  /** Codex's own app-server daemon (`daemon_auto_start`) outlives the TUI that started it, and IsolatedDaemon.close
   *  fails on a process left in its root: this case's, found by their path in the case's Codex home, are ended. */
  async endCodexDaemon(): Promise<void> {
    const home = this.daemon?.env.CODEX_HOME
    if (!home) return
    const left = (): number[] => execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n')
      .filter((l) => l.includes(`${home}/packages/app-server-daemon/`))
      .map((l) => Number(l.trim().split(/\s+/)[0]))
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      for (const pid of left()) { try { process.kill(pid, signal) } catch { /* gone */ } }
      if (await until('Codex\'s daemon gone', () => left().length === 0 || null, 10_000, 200).catch(() => null)) return
    }
  }

  async close(): Promise<void> {
    try { if (this.daemon) writeFileSync(join(this.out, 'daemon.log'), this.daemon.log()) } catch { /* nothing to keep */ }
    // Its pane gone before the folder its launch script is in (#5028); one still running fails the close at its end.
    const panes = await killServer(async (...args) => this.tmux(...args).trim()).then(() => null, (error: unknown) => error)
    rmSync(join(this.sock, '..'), { recursive: true, force: true })
    await this.endCodexDaemon()
    await this.desk?.close()
    await this.daemon?.close()
    await this.stub?.close()
    if (panes) throw panes
  }
}

interface ListedHook { eventName: string; trustStatus: string }

/** The hooks a real Codex finds in [env]'s home, and whether it trusts each, asked of its app server. */
function listedHooks(install: string, env: Record<string, string>, cwd: string): Promise<ListedHook[]> {
  return new Promise((resolve, reject) => {
    const codex = spawn(join(install, 'bin', 'codex'), ['app-server'], { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    const end = (settle: () => void): void => { clearTimeout(late); codex.kill('SIGKILL'); settle() }
    const late = setTimeout(() => end(() => reject(new Error('Codex did not list its hooks within 30 s'))), 30_000)
    const say = (message: unknown): void => { codex.stdin.write(`${JSON.stringify(message)}\n`) }
    codex.on('error', (error) => end(() => reject(error)))
    codex.on('exit', () => end(() => reject(new Error('Codex ended before it listed its hooks'))))
    codex.stdin.on('error', () => { /* its exit says it */ })
    let text = ''
    codex.stdout.on('data', (chunk: Buffer) => {
      text += chunk
      const lines = text.split('\n')
      text = lines.pop()!
      for (const line of lines) {
        let message: { id?: number; result?: { data?: Array<{ hooks: ListedHook[] }> } }
        try { message = JSON.parse(line) } catch { continue }
        if (message.id === 1) { say({ method: 'initialized' }); say({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } }) }
        if (message.id === 2) end(() => message.result?.data ? resolve(message.result.data.flatMap(({ hooks }) => hooks)) : reject(new Error('Codex refused to list its hooks')))
      }
    })
    say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'harness-e2e', version: '0' } } })
  })
}

const HOMES = ['plain .codex', 'linked .codex', 'linked home', 'linked .codex, CODEX_HOME set'] as const

/** Harness installs its hooks into Codex's own home, reached as [kind] says; throws unless Codex trusts them all. */
async function homeHooks(install: string, kind: (typeof HOMES)[number]): Promise<void> {
  const out = join(OUT!, basename(install))
  mkdirSync(out, { recursive: true })
  const note = (line: string): void => {
    appendFileSync(join(out, 'homes.log'), `${kind}: ${line}\n`)
    console.log(`[${basename(install)}] ${kind}: ${line}`)
  }
  const d = await IsolatedDaemon.create({ scriptPath: join(BUNDLE!, 'cli.js') })
  try {
    const moved = join(d.root, 'moved')
    mkdirSync(moved, { mode: 0o700 })
    if (kind === 'linked home') {
      symlinkSync(d.env.HOME!, join(d.root, 'person'))
      d.env.HOME = join(d.root, 'person')
    }
    const home = join(d.env.HOME!, '.codex')
    if (kind.startsWith('linked .codex')) symlinkSync(moved, home)
    else mkdirSync(home, { mode: 0o700 })
    // Named to the daemon, as every daemon under test must (assertHooksContained): its own default, the same path. Codex
    // is told of it only where the case says so.
    d.env.CODEX_HOME = home
    await d.start()
    await until('Codex\'s hooks installed', () => installOutcome('codex').test(d.log()) || null, MIN, 250)
    const env: Record<string, string> = {
      HOME: d.env.HOME!, PATH: `${join(install, 'bin')}:${d.env.PATH}`, TMPDIR: d.env.TMPDIR!,
      ...(kind.endsWith('CODEX_HOME set') && { CODEX_HOME: home }),
    }
    const said = (hooks: ListedHook[]): string => hooks.map((h) => `${h.eventName} ${h.trustStatus}`).join(', ') || 'none'
    const hooks = await listedHooks(install, env, d.projectsDir)
    note(said(hooks))
    if (hooks.length === 0) throw new Error('Codex lists none of Harness\'s hooks')
    const refused = hooks.filter((h) => h.trustStatus !== 'trusted')
    if (refused.length) throw new Error(`${refused.length} of ${hooks.length} hooks not trusted`)
  } finally {
    await d.close()
  }
}

const installs = BUNDLE && CODEX && OUT ? CODEX.split(':').filter(Boolean) : []

// The check itself, with no Codex: the start line has quotation marks and line breaks, which JSON writes escaped (#6357).
describe('the start line check', () => {
  const line = 'Harness: ring the dial with harness device notify "[the ask]" --suggest "[your pick]".\nThen stop.'
  const input = [
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `<hook_context>${line}</hook_context>` }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: PROMPT }] },
  ]

  it('finds a line with quotation marks and line breaks where Codex puts it', () => {
    expect(startLineIn(input, line)).toBe(true)
  })

  it('finds no line the input lacks', () => {
    expect(startLineIn(input, 'Harness: another line')).toBe(false)
    expect(startLineIn([], line)).toBe(false)
  })
})

describe('Codex hook trust on a real Codex', () => {
  if (installs.length === 0) {
    it.skip('needs CODEX_TRUST_BUNDLE, CODEX_TRUST_CODEX and CODEX_TRUST_OUT: run it through cli/e2e/codexHookTrust/run.sh')
    return
  }

  for (const install of installs) {
    it(`${basename(install)}: ${versionOf(install)}`, async () => {
      const c = new Case(install)
      let failure: Error | null = null
      try {
        c.evidence(`network check: no connection (${await networkCheck()})`)
        c.evidence(`bundle: ${execFileSync(process.execPath, [join(BUNDLE!, 'cli.js'), '--version'], { encoding: 'utf8' }).trim()}`)
        const { work, env } = await c.setUp()
        await c.turn(work, env)
        if (c.reasons.length) failure = new Error(c.reasons.join(' · '))
      } catch (error) {
        failure = error as Error
      }
      c.evidence(failure ? `verdict: failed: ${failure.message}` : 'verdict: passed')
      // A failed clean-up fails the case too, but never hides its reasons; the evidence, whose verdict is already
      // written, says so.
      try {
        await c.close()
      } catch (error) {
        c.evidence(`clean-up failed: ${(error as Error).message}`)
        failure ??= error as Error
      }
      if (failure) throw failure
    }, 10 * MIN)

    for (const kind of HOMES) it(`${basename(install)}: ${versionOf(install)}, ${kind}`, () => homeHooks(install, kind), 3 * MIN)
  }
})
