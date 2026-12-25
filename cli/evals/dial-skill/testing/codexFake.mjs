/**
 * The fake Codex (codexFake.ts makes it ready, and says what a plan may hold). It reads the home as Codex does, runs its
 * hook, and leaves a rollout and a stream in Codex's shapes. Its process is Node's and none of its files is named for
 * Codex, so nobody's daemon takes it for one; a rollout is written under another name and then renamed, so it holds no
 * rollout open. Each process of it that waits, waits on the test's gate and ends with it: none outlives its test.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { constants } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse } from 'smol-toml'

const [, shim, ...args] = process.argv
const plan = JSON.parse(readFileSync(join(dirname(dirname(shim)), 'plan.json'), 'utf8'))
const log = (name) => join(plan.log, name)
/** When a week begins again, in seconds (codexFake.ts WEEK_RESETS_AT), and the five hours' window. */
const WEEK_RESETS_AT = 1_798_416_000
const HOURS_RESET_AT = 1_798_000_000

if (args[0] === 'exec') {
  // Before anything else is done: what the runner had written when it started this.
  for (const [i, file] of (plan.copies ?? []).entries()) if (existsSync(file)) copyFileSync(file, log(`copy-${starts()}-${i}`))
  appendFileSync(log('starts'), `${JSON.stringify({ args, env: process.env, cwd: process.cwd(), pid: process.pid })}\n`)
}

function starts() {
  return existsSync(log('starts')) ? readFileSync(log('starts'), 'utf8').trim().split('\n').length : 0
}

/** The runs that were given this prompt, this one too. */
function runsOf(prompt) {
  return readFileSync(log('starts'), 'utf8').trim().split('\n').filter((line) => JSON.parse(line).args.at(-1) === prompt).length
}

/** Is on the test's list under `name`, with its start, writes each signal it gets and ends by it, and says when it has ended by
 *  itself. */
function known(name) {
  const { stdout } = spawnSync('/bin/ps', ['-ww', '-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } })
  // What an earlier process of this pid said is not this one's.
  if (stdout) writeFileSync(log(`started/${process.pid}`), stdout.trim())
  else rmSync(log(`started/${process.pid}`), { force: true })
  writeFileSync(log(`pids/.${process.pid}`), name)
  renameSync(log(`pids/.${process.pid}`), log(`pids/${process.pid}`))
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => {
      appendFileSync(log('signals'), `${name} ${signal}\n`)
      process.exit(128 + constants.signals[signal])
    })
  }
}

/** Waits for the test's word. The test's end is a word too. */
function gate(name) {
  return new Promise((done) => {
    const socket = connect(plan.port, '127.0.0.1', () => socket.write(`${name} ${process.pid}\n`))
    const gone = () => process.exit(9)
    socket.on('end', gone).on('error', gone).on('data', (said) => {
      if (String(said).includes('?')) socket.write('here\n')
      if (!String(said).includes('!')) return
      socket.off('end', gone).end()
      done()
    })
  })
}

/** A process the fake starts: its code-mode host, in a group of its own, or a command. A host ends with its pipe, as Codex's
 *  does, unless it `stays`. */
async function beside(name, how) {
  known(name)
  const dropped = new Promise((done) => process.stdin.resume().on('end', done).on('error', done))
  process.stdout.on('error', () => {}).write('up\n')
  if (how === 'stays') await gate(name)
  else await dropped
  if (how === 'slow') await gate(`${name} dropped`)
  appendFileSync(log('ended'), `${name}\n`)
  process.exit(0)
}

async function exec() {
  known('codex')
  const resumed = args.includes('resume') ? args[args.indexOf('resume') + 1] : null
  const prompt = args.at(-1)
  const planned = plan.turns[prompt] ?? plan.turns['*'] ?? {}
  // A later run reads the login again, which another Codex refreshed.
  const t = planned.rejected === 'once' && runsOf(prompt) > 1 ? { ...planned, rejected: undefined } : planned
  if (t.dies !== undefined) return void process.stderr.write(t.dies, () => process.exit(1))
  const run = new Run(resumed, prompt, t)
  if (t.host) await start('codex-code-mode-host', t.host)
  for (const one of t.commands ?? []) await start(one, 'stays')
  run.begin()
  if (t.says !== undefined) process.stderr.write(t.says)
  if (t.wants) await run.asksTheStub()
  else if ((plan.asks || !run.login) && !t.silent) await run.bringsItsToken().catch(() => {})
  for (const step of t.steps ?? []) run.step(step)
  for (const plant of t.plants ?? []) put(plant)
  if (t.refreshed) rewritten(target())
  if (t.temp) writeFileSync(join(dirname(target()), t.temp), '')
  if (t.login) loses(t.login)
  if (t.hang) {
    run.save()
    await gate('codex')
  }
  run.end()
  appendFileSync(log('ended'), 'codex\n')
  // What it printed is written first: the stream may be a pipe.
  process.stdout.write('', () => process.exit(t.exit ?? 0))
}

/** Starts one of its own processes, and goes on once it is there. */
function start(name, how) {
  return new Promise((done) => {
    const child = spawn(shim, ['beside', name, how], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
    child.stdout.once('data', () => {
      // The run does not wait for it.
      for (const one of [child, child.stdin, child.stdout]) one.unref()
      done()
    })
  })
}

/** The login's file, by the home's link. */
function target() {
  return readlinkSync(join(process.env.CODEX_HOME, 'auth.json'))
}

/** As a refresh does: new bytes in a new file. */
function rewritten(file, text = '{"dummy":"refreshed"}\n') {
  writeFileSync(`${file}.new`, text, { mode: 0o600 })
  renameSync(`${file}.new`, file)
}

/** The link to the login becomes a file, leads elsewhere, or is gone. */
function loses(how) {
  const link = join(process.env.CODEX_HOME, 'auth.json')
  unlinkSync(link)
  if (how === 'replaced') writeFileSync(link, '{"dummy":"a file"}\n', { mode: 0o600 })
  if (how === 'elsewhere') symlinkSync('/dev/null', link)
}

/** A file or a link, in the repo, the run's folder or the home. */
function put({ in: where, path, text, link }) {
  const at = join({ repo: process.cwd(), root: dirname(process.cwd()), home: process.env.CODEX_HOME }[where], path)
  mkdirSync(dirname(at), { recursive: true })
  if (link !== undefined) symlinkSync(link, at)
  else writeFileSync(at, text ?? 'x\n')
}

/** One run: what its rollout and its stream get. */
class Run {
  #lines = []
  #id = 0

  constructor(resumed, prompt, t) {
    this.thread = resumed ?? randomUUID()
    this.turn = randomUUID()
    this.prompt = prompt
    this.t = t
    const { CODEX_HOME } = process.env
    this.home = CODEX_HOME
    this.login = existsSync(join(CODEX_HOME, 'auth.json'))
    this.config = parse(readFileSync(join(CODEX_HOME, 'config.toml'), 'utf8'))
    this.model = t.model ?? this.config.model
    const day = join(CODEX_HOME, 'sessions', '2026', '11', '30')
    mkdirSync(day, { recursive: true })
    this.file = join(day, `rollout-2026-11-30T10-00-00-${this.thread}.jsonl`)
    if (resumed) this.#lines = readFileSync(this.file, 'utf8').trimEnd().split('\n')
  }

  say(event) { console.log(JSON.stringify(event)) }

  #add(type, payload) { this.#lines.push(JSON.stringify({ timestamp: '2026-11-30T10:00:00.000Z', type, payload })) }
  #event(type, more) { this.#add('event_msg', { type, turn_id: this.turn, ...more }) }
  #next() { return `c${this.turn.slice(0, 8)}-${++this.#id}` }

  #given(role, ...texts) {
    const given = texts.filter(([, text]) => text !== null)
    if (given.length === 0) return
    this.#add('response_item', { type: 'message', role, content: given.map(([, text]) => ({ type: 'input_text', text })),
      internal_chat_message_metadata_passthrough: { turn_id: this.turn, content_item_kinds: given.map(([kind]) => kind) } })
  }

  #answer(one) {
    this.#add('response_item', { ...one, internal_chat_message_metadata_passthrough: { turn_id: this.turn } })
    this.#add('token_usage_record', { turn_id: this.turn, usage: { input_tokens: 1000, cached_input_tokens: 400, cache_write_input_tokens: 0, output_tokens: 50 } })
    this.#limits()
  }

  /** The rate limits after an answer, as 0.180.0 records them: a token_count with no turn of its own, the default limit's
   *  family, the week as the second window (protocol/src/protocol.rs RateLimitSnapshot at rust-v0.180.0). */
  #limits() {
    const window = (used_percent, window_minutes, resets_at) => ({ used_percent, window_minutes, resets_at })
    const [primary, secondary] = this.t.week === undefined ? [null, null] : [window(Math.min(100, this.t.week + 10), 300, HOURS_RESET_AT), window(this.t.week, 10_080, WEEK_RESETS_AT)]
    this.#add('event_msg', { type: 'token_count', info: null, rate_limits: { limit_id: 'codex', limit_name: null, primary, secondary, credits: null, individual_limit: null,
      spend_control_reached: null, plan_type: this.t.week === undefined ? null : 'plus', rate_limit_reached_type: null } })
  }

  /** All that comes before the model's first word. */
  begin() {
    this.say({ type: 'thread.started', thread_id: this.thread })
    if (this.t.reroute) this.#error(`model rerouted: ${this.config.model} -> ${this.t.reroute} (high demand)`)
    this.say({ type: 'turn.started' })
    if (this.t.retried) this.say({ type: 'error', message: `Reconnecting... 2/5 (${this.t.retried})` })
    const first = this.#lines.length === 0
    if (!existsSync(join(this.home, 'installation_id'))) writeFileSync(join(this.home, 'installation_id'), randomUUID())
    const instructions = this.t.instructions ?? 'You are a coding agent.'
    const tools = this.t.tools ?? plan.tools
    if (first) this.#add('session_meta', { id: this.thread, cli_version: this.t.version ?? plan.version ?? '0.180.0', base_instructions: { text: instructions } })
    // A resumed turn gives its own again, where the plan has one for it.
    else if (this.t.instructions) this.#add('session_meta', { id: this.thread, base_instructions: { text: instructions } })
    this.#event('task_started', {})
    if (this.t.managed) this.#add('world_state', { state: { managed_developer_instructions: { text: this.t.managed } } })
    if (tools && (first || this.t.tools)) this.#add('response_item', { type: 'additional_tools', role: 'developer', tools })
    if (first) {
      this.#given('developer', ['host_skills.instructions', this.#skills()])
      const rules = join(process.cwd(), 'AGENTS.md')
      this.#given('user', ['agents_md.instructions', existsSync(rules) ? `# AGENTS.md instructions for ${process.cwd()}\n\n${readFileSync(rules, 'utf8')}` : null])
    }
    const id = this.t.profile ?? this.config.default_permissions
    const on = this.t.network || this.config.permissions?.[this.config.default_permissions]?.network?.enabled !== false
    this.#add('turn_context', { turn_id: this.turn, model: this.model, effort: this.t.effort ?? this.config.model_reasoning_effort, active_permission_profile: { id },
      permission_profile: { type: 'managed', file_system: { type: 'restricted' }, network: on ? 'enabled' : 'restricted' },
      sandbox_policy: { type: 'workspace-write', network_access: on }, file_system_sandbox_policy: { kind: 'restricted' } })
    for (const line of this.#hooks()) this.#given('developer', ['hooks.additional_context', line])
    this.#given('user', ['user.text', this.prompt])
  }

  #error(message) { this.say({ type: 'item.completed', item: { id: this.#next(), type: 'error', message } }) }

  #skills() {
    const folder = join(this.home, 'skills')
    const names = existsSync(folder) ? readdirSync(folder).filter((name) => existsSync(join(folder, name, 'SKILL.md'))) : []
    // By name and path alone, as 0.180.0 lists a skill.
    const lines = names.filter((name) => name !== this.t.missing).map((name) => `- ${name}: (file: r0/${name}/SKILL.md)`)
    return `<skills_instructions>\n${lines.join('\n')}\n</skills_instructions>`
  }

  /** What each SessionStart command of hooks.json gives the model. */
  #hooks() {
    const file = join(this.home, 'hooks.json')
    const { hooks = {} } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    return (hooks.SessionStart ?? []).flatMap((one) => one.hooks).flatMap(({ command }) => {
      const { stdout } = this.#shell(command)
      const said = stdout ? JSON.parse(stdout).hookSpecificOutput?.additionalContext : undefined
      return said === undefined ? [] : [said]
    })
  }

  #shell(line) {
    // As the eval's config has it: Codex's own git calls are confined, the agent's are not.
    const { GIT_DIR: _, GIT_WORK_TREE: __, ...env } = process.env
    return spawnSync('/bin/sh', ['-c', line], { cwd: process.cwd(), env, encoding: 'utf8', input: '{}' })
  }

  /** Runs a command for real, and leaves its item. */
  #ran(id, line) {
    const { status, stdout, stderr } = this.#shell(line)
    const output = stdout + stderr
    this.#event('item_completed', { item: { type: 'CommandExecution', id, command: ['/bin/zsh', '-c', line], status: 'completed', aggregated_output: output, exit_code: status } })
    this.say({ type: 'item.completed', item: { id, type: 'command_execution', command: `/bin/zsh -c '${line}'`, aggregated_output: output, exit_code: status, status: 'completed' } })
    return output
  }

  #call(one, output) {
    const call_id = this.#next()
    this.#answer({ ...one, call_id })
    this.#add('response_item', { type: `${one.type}_output`, call_id, output: output(call_id), internal_chat_message_metadata_passthrough: { turn_id: this.turn } })
  }

  step(step) {
    const direct = (name, given) => ({ type: 'function_call', name, arguments: JSON.stringify(given) })
    if ('exec' in step) this.#call(direct('exec_command', { cmd: step.exec }), (id) => `Process exited with code 0\nOutput:\n${this.#ran(id, step.exec)}`)
    else if ('js' in step) {
      this.#call({ type: 'custom_tool_call', name: 'exec', input: step.js },
        () => [{ type: 'input_text', text: 'Script completed\n' }, ...(step.ran ?? []).map((line) => ({ type: 'input_text', text: this.#ran(`exec-${this.#next()}`, line) }))])
    } else {
      this.#call(direct(step.call, step.args), () => '{"accepted":true}')
      if (step.call.endsWith('_async')) this.say({ type: 'item.completed', item: { id: this.#next(), type: 'agent_message', text: JSON.stringify(step.args) } })
    }
  }

  /** Asks the stub what to do, as Codex does, and answers each call with what the plan wants of it: the checks of a
   *  preflight are read from the stub's requests. */
  async asksTheStub() {
    const { direct = [], code = [], js = {} } = this.t.wants
    const { base_url } = this.config.model_providers.stub
    const token = this.t.token ?? (existsSync(join(this.home, 'auth.json')) ? JSON.parse(readFileSync(target(), 'utf8')).tokens.access_token : '')
    const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: this.prompt }] }]
    const head = 'Chunk ID: 000000\nWall time: 0.0 seconds\nProcess exited with code 0\nOutput:\n'
    for (;;) {
      const asked = { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ model: this.model, input }) }
      const answer = await (await fetch(`${base_url}/responses`, asked)).text()
      const item = JSON.parse(/^data: (.*"response\.output_item\.done".*)$/m.exec(answer)[1]).item
      input.push(item)
      if (item.type === 'message') return
      const texts = []
      if (item.type === 'function_call') texts.push(`${head}${direct.shift()}`)
      else if (/^await check\(/m.test(item.input)) for (const [, id] of item.input.matchAll(/^await check\("([^"]+)"/gm)) texts.push(JSON.stringify({ id, got: js[id] }))
      else {
        const Script = Object.getPrototypeOf(async () => {}).constructor
        await new Script('text', 'tools', item.input)((text) => texts.push(text), { exec_command: async () => ({ exit_code: 0, output: code.shift() }) })
      }
      input.push({ type: `${item.type}_output`, call_id: item.call_id, output: item.type === 'function_call' ? texts[0] : texts.map((text) => ({ type: 'input_text', text })) })
    }
  }

  /** Asks the stub once, with the token of its login's file, which it may refresh first. A home with no login has none. */
  async bringsItsToken() {
    const { base_url } = this.config.model_providers.stub
    let tokens = this.login ? JSON.parse(readFileSync(target(), 'utf8')).tokens : {}
    const post = (url, body, token) => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    })
    if (this.t.refreshes) {
      tokens = { ...tokens, ...await (await post(process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE, { refresh_token: tokens.refresh_token })).json() }
      if (this.t.refreshes === 'saved') rewritten(target(), JSON.stringify({ auth_mode: 'chatgpt', tokens }))
    }
    const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: this.prompt }] }]
    await (await post(`${base_url}/responses`, { model: this.model, input }, this.t.token ?? tokens.access_token)).text()
  }

  end() {
    const failed = this.t.limit ? "You've hit your usage limit. Try again later." : this.t.rejected ? 'Your access token could not be refreshed. Please sign in again.' : this.t.failed
    const text = this.t.text ?? 'Done.'
    if (failed) {
      // Its rollout has an end as a whole turn's has (codex-rs/core/src/tasks at rust-v0.180.0).
      this.#event('task_complete', { last_agent_message: null })
      this.say({ type: 'turn.failed', error: { message: failed } })
    } else {
      this.#answer({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
      this.say({ type: 'item.completed', item: { id: this.#next(), type: 'agent_message', text } })
      this.#event('task_complete', { last_agent_message: text })
      this.say({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } })
    }
    this.save()
  }

  save() {
    if (this.t.rollout === 'none') return
    const lines = this.t.rollout === 'bare' ? this.#lines.filter((line) => !line.includes('"type":"turn_context"')) : this.#lines
    const text = `${lines.join('\n')}\n`
    const other = join(dirname(this.file), `.${basename(this.file).slice('rollout-'.length)}`)
    writeFileSync(other, this.t.rollout === 'torn' ? text.slice(0, -20) : text)
    renameSync(other, this.file)
  }
}

if (args[0] === '--version') console.log(`codex-cli ${plan.version ?? '0.180.0'}`)
else if (args[0] === 'exec') await exec()
else if (args[0] === 'beside') await beside(args[1], args[2])
