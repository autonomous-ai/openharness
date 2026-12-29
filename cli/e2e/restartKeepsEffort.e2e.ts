/**
 * A restart keeps the model and effort the agent runs now (#6038). First, the fakes run as the real CLIs did on the stubs:
 * real Claude Code 2.1.357 and real Codex 0.172.0 and 0.180.0 in a container with no network, made-up homes and a local stub
 * (the #6038 kit), each rule below read off those runs. Every account is made up.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { sid } from '../src/lib/log.js'
import { AccountAgent, AccountsDaemon, GO_ON, type Json, type TestAccount } from './harness/accounts.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, fakeEngineShim, until } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { signedInDaemon } from './harness/fleet.js'
import { launchesOf, transcriptOf } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined

/** The most folders one test makes of an engine. */
const HOMES_PER_TEST = 2

/** One daemon for all, and a new one after a test that failed, or before one that could make more folders than its core
 *  can know (harness/accounts.ts `hasRoomFor`). */
beforeEach(async () => {
  if (on && !on.hasRoomFor(HOMES_PER_TEST)) {
    await on.close()
    on = undefined
  }
  on ??= await AccountsDaemon.start()
  const from = on.d.log().length, { d } = on
  onTestFailed(() => {
    console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-160).join('\n')}\n---- hooks\n${d.hookLog().split('\n').slice(-30).join('\n')}`)
  })
}, 120_000)
afterEach(async ({ task }) => {
  const last = on
  if (task.result?.state !== 'fail') {
    try { return await last?.clear() } catch (error) { await gone(); throw error }
  }
  await gone()
  async function gone(): Promise<void> {
    on = undefined
    await last?.close()
  }
})
afterAll(async () => { await on?.close() })

const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5', HAIKU = 'claude-haiku-5-5'
const CAVEAT = '<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It\'s recorded here as context for later messages.</local-command-caveat>'

const recordsIn = (file: string): Json[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
/** The agent's own answers in [file], one a turn, each with the model and the effort its turn ran at. */
const repliesIn = (file: string): Json[] => recordsIn(file)
  .filter((record) => record.type === 'assistant' && !record.isSidechain && record.message.stop_reason === 'end_turn')
  .map((record) => ({ model: record.message.model, effort: record.effort }))
const lastReply = (file: string): Json | undefined => repliesIn(file).at(-1)
/** A command's own output records. */
const outputsIn = (file: string): Json[] => recordsIn(file)
  .filter((record) => record.type === 'user' && typeof record.message.content === 'string' && record.message.content.startsWith('<local-command-stdout>'))

/** What a home's `settings.json` says of the model and its levels. */
function savedIn({ settings }: TestAccount): Json {
  const { model, modelSettings } = JSON.parse(readFileSync(join(settings, 'settings.json'), 'utf8'))
  return { model, modelSettings }
}

/** [text] typed as the person types a local command: no turn, three records, and what the CLI answers. */
async function typed(agent: AccountAgent, text: string): Promise<Json[]> {
  const file = agent.transcript(agent.a)!, before = outputsIn(file).length
  agent.send(text)
  await until(`the answer to ${text}`, () => outputsIn(file).length > before, 30_000, 20)
  return recordsIn(file).filter((record) => record.type === 'user').slice(-3)
}

/** A Claude Code agent on [a] whose launch names [launch]'s model and effort (its `launchModel`), with no turn yet. */
async function created(a: TestAccount, launch: { model?: string; effort?: string } = {}): Promise<AccountAgent> {
  const { client, d } = on!, cwd = join(d.projectsDir, `launched-${randomUUID()}`), name = `launched-${launch.model ?? ''}-${launch.effort ?? ''}-${randomUUID().slice(0, 8)}`
  const from = d.log().length
  mkdirSync(cwd)
  const made = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name, claudeHome: a.home, ...launch }, 90_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  const agent = await AccountAgent.named(on!, a, name)
  // Discovery can bind it before its first hook, by a process it saw as it started. That hook brings one more pass, which
  // records the process under the name it has since taken: a restart asked before that is refused, as its agent changed.
  await until('its first hook to be taken', () => d.log().slice(from).includes(`[hooks] ${sid(agent.sessionId)} SessionStart · engine=claude`), 60_000, 20)
  await agent.bound(from)
  return agent
}

/** The same, its first turn done. */
async function launched(a: TestAccount, launch: { model?: string; effort?: string }): Promise<AccountAgent> {
  const agent = await created(a, launch)
  await agent.turn('before the restart')
  return agent
}

/** The daemon's own `claude`, while a test runs another version in its place. */
let ownShim: string | undefined

/** Claude Code [version] started by hand in a terminal of Harness, in [a]'s folder, with [args]: its conversation, once its
 *  first turn is done. The daemon's own `claude` is that version until the test ends. */
async function startedByHand(a: TestAccount, version: string, args: string[]): Promise<string> {
  const { client, d } = on!, shim = join(d.binDir, 'claude'), cwd = join(d.projectsDir, `by-hand-${version}`)
  mkdirSync(cwd, { recursive: true })
  if (ownShim === undefined) {
    const own = ownShim = readFileSync(shim, 'utf8')
    // A test that failed has closed its daemon, and its folders with it.
    onTestFinished(() => { if (existsSync(shim)) writeFileSync(shim, own, { mode: 0o755 }); ownShim = undefined })
  }
  writeFileSync(shim, fakeEngineShim('claude', { ...d.engineConfig, accounts: {}, version }), { mode: 0o755 })
  const opened = await client.request('agent_create', { engine: 'terminal', cwd }, 60_000)
  expect(opened.error, JSON.stringify(opened)).toBeUndefined()
  const rows = async (): Promise<Json[]> => (await client.request('agents_list', {})).agents
  const { tmuxPane } = await until('the terminal', async () => (await rows()).find((row) => row.id === opened.agent.id && row.status === 'active' && row.tmuxPane), 60_000, 50)
  await d.tmux.run('send-keys', '-t', tmuxPane, '-l', `CLAUDE_CONFIG_DIR='${a.home}' claude ${args.join(' ')}`)
  await d.tmux.run('send-keys', '-t', tmuxPane, 'Enter')
  const row = await until('Claude Code on its conversation', async () => (await rows()).find((each) => each.id === opened.agent.id && each.engine === 'claude' && each.sessionId), 60_000, 50)
  await client.turn(row.id, 'the first turn')
  return transcriptOf('claude', a, row.sessionId)!
}

/** The daemon's own Codex is [version] until the test ends. Renamed over the old one, so no start reads half of it. */
function codexAt(version: string): void {
  const shim = join(on!.d.binDir, 'codex'), own = readFileSync(shim, 'utf8')
  const at = own.replace('m.run("codex", {', `m.run("codex", {"version":${JSON.stringify(version)},`)
  expect(at).not.toBe(own)
  writeFileSync(`${shim}.new`, at, { mode: 0o755 })
  renameSync(`${shim}.new`, shim)
  // A test that failed has closed its daemon, and its folders with it.
  onTestFinished(() => { if (existsSync(shim)) writeFileSync(shim, own, { mode: 0o755 }) })
}

/** What Codex [agent]'s rollout in [a]'s folder records of the model and effort, line by line: each turn's context and each
 *  settings change. */
const codexSettingsIn = (agent: AccountAgent, a: TestAccount): Json[] => recordsIn(agent.transcript(a)!)
  .filter((record) => record.type === 'turn_context' || record.payload?.type === 'thread_settings_applied')

/** [a]'s config.toml names [model] and [effort] in the place of those it named: TOML takes a key once. */
function renamed(a: TestAccount, model: string, effort: string): void {
  const file = join(a.settings, 'config.toml')
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^model = .*$/m, `model = "${model}"`).replace(/^model_reasoning_effort = .*$/m, `model_reasoning_effort = "${effort}"`))
}

/** The window's own restart of Codex [agent], and what it then says it runs. Codex runs its SessionStart inside its first
 *  turn, so the restart is read off its screen: its first start said nothing it runs. */
async function restartedCodex(agent: AccountAgent): Promise<string[]> {
  const answer = await on!.client.request('agent_restart', { agentId: agent.id }, 90_000)
  expect(answer.error, JSON.stringify(answer)).toBeUndefined()
  const said = await until('what the resumed Codex runs', async () => (await agent.screen()).match(/(?:subagent \S+ )?runs \S+ · \S+/g), 60_000, 50)
  return [...said]
}

/** [agent]'s engine started by hand on its conversation in [a]'s folder, through the daemon's own shim, with [argv]: what it
 *  says it runs. It is ended once it has said it, before any prompt. */
async function saidByHand(agent: AccountAgent, a: TestAccount, argv: string[]): Promise<string[]> {
  const { d } = on!
  // An agent found by its name has no folder on its row (`AccountAgent.named`): its conversation names the one it began in,
  // where Claude Code looks for it.
  const cwd = agent.cwd ?? recordsIn(agent.transcript(a)!).find((record) => typeof record.cwd === 'string')?.cwd
  const engine = spawn(join(d.binDir, agent.engine), argv, { cwd,
    env: { ...d.env, [agent.engine === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']: a.home! }, stdio: 'pipe' })
  const ended = new Promise((resolve) => engine.on('exit', resolve))
  let said = ''
  engine.stdout.on('data', (chunk) => { said += chunk })
  engine.stderr.on('data', (chunk) => { said += chunk })
  try {
    await until(`what ${agent.engine} ${argv.join(' ')} runs`, () => /runs \S+ · \S+/.test(said), 30_000, 20)
  } finally {
    engine.kill('SIGTERM')
    await ended
  }
  return said.match(/(?:subagent \S+ )?runs \S+ · \S+/g) ?? []
}

/** Codex started by hand on [agent]'s thread, `codex resume <id> [args]`: what it says it runs. */
const resumedByHand = (agent: AccountAgent, a: TestAccount, args: string[] = []): Promise<string[]> =>
  saidByHand(agent, a, ['resume', agent.sessionId, ...args])

/** Claude Code started by hand on [agent]'s conversation, `claude --resume <id> [args]`: what it says it runs. These proofs are
 *  of the CLI alone, with what it is passed: Harness's own restart now passes what the conversation runs (#6038). */
const claudeResumedByHand = (agent: AccountAgent, a: TestAccount, args: string[] = []): Promise<string[]> =>
  saidByHand(agent, a, ['--resume', agent.sessionId, ...args])

/** A Codex agent on [a] whose thread has had no turn yet. */
async function untouched(a: TestAccount): Promise<AccountAgent> {
  const { client, d } = on!, cwd = join(d.projectsDir, `no-turn-${Date.now()}`), name = `no-turn-${Date.now()}`
  mkdirSync(cwd)
  const created = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true, name, codexHome: a.home }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  return AccountAgent.named(on!, a, name)
}

/** Codex's `/model` on [agent]: the model on row [row] of the full list, then on its reasoning screen [keys], then Enter (the
 *  default) or `s` (this session alone). [onReasoning] reads that screen before the choice. */
async function picked(agent: AccountAgent, row: number, keys: string[], take: 'Enter' | 's', onReasoning?: (screen: string) => void): Promise<void> {
  const { d } = on!, keysTo = (...words: string[]) => d.tmux.run('send-keys', '-t', agent.pane, ...words)
  await keysTo('-l', '/model')
  await keysTo('Enter')
  await until('the model list', async () => (await agent.screen()).includes('Select Model and Effort'), 15_000, 20)
  await keysTo('-l', String(row))
  const screen = await until('the reasoning screen', async () => {
    const shown = await agent.screen()
    return shown.includes('Select Reasoning Level for') ? shown : null
  }, 15_000, 20)
  for (const key of keys) await keysTo(key)
  if (onReasoning) onReasoning(keys.length ? await agent.screen() : screen)
  await keysTo(...take === 's' ? ['-l', 's'] : ['Enter'])
  await until('the picker closed', async () => !(await agent.screen()).includes('Select Reasoning Level for'), 15_000, 20)
}

/** The catalog Codex 0.160 keeps in [a]'s folder, which its `/model` lists: 4 is GPT-6-Luna, 2 GPT-6-Astra. */
const catalogIn = (a: TestAccount): void => copyFileSync(join(CLI_ROOT, 'src/lib/__fixtures__/codex-home-0.160/models_cache.json'), join(a.home!, 'models_cache.json'))

describe('the fakes run as the real CLIs did on the stubs (#6038)', () => {
  it('claude: /effort writes the three linked records and the per-model level; max, ultracode and auto save as Claude Code does', async () => {
    const a = await on!.account('claude'), b = await on!.account('claude')
    on!.prefers(a, OPUS, 'high')
    on!.prefers(b, HAIKU, 'low')
    const agent = await AccountAgent.begin(on!, a), other = savedIn(b)
    const [caveat, command, output] = await typed(agent, '/effort xhigh')
    expect([caveat, command, output].map((record) => record.message.content)).toEqual([CAVEAT,
      '<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>xhigh</command-args>',
      '<local-command-stdout>Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning than high, just below maximum (on supported models)</local-command-stdout>'])
    expect(caveat.isMeta).toBe(true)
    expect([command.parentUuid, output.parentUuid]).toEqual([caveat.uuid, command.uuid])
    expect(new Set([caveat, command, output].map((record) => record.promptId)).size).toBe(1)
    expect(caveat.promptId).toEqual(expect.any(String))
    expect([caveat, command, output].every((record) => record.isSidechain === false)).toBe(true)
    const xhigh = { model: OPUS, modelSettings: { [OPUS]: { effortLevel: 'xhigh' } } }
    expect(savedIn(a)).toEqual(xhigh)
    expect((await typed(agent, '/effort max')).at(-1)!.message.content).toBe('<local-command-stdout>Set effort level to max (this session only): Maximum capability with deepest reasoning. May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.</local-command-stdout>')
    expect(savedIn(a)).toEqual(xhigh)
    expect((await typed(agent, '/effort ultracode')).at(-1)!.message.content).toBe('<local-command-stdout>Ultracode on (this session only): dynamic workflows on every task. Effort stays max.</local-command-stdout>')
    expect(savedIn(a)).toEqual(xhigh)
    expect((await typed(agent, '/effort turbo')).at(-1)!.message.content).toBe('<local-command-stdout>Unknown option: turbo. Options: low, medium, high, xhigh, max, auto, ultracode [on|off]</local-command-stdout>')
    expect(savedIn(a)).toEqual(xhigh)
    expect((await typed(agent, '/effort auto')).at(-1)!.message.content).toBe('<local-command-stdout>Effort level set to auto</local-command-stdout>')
    expect(savedIn(a).modelSettings?.[OPUS]?.effortLevel).toBeUndefined()
    await agent.turn('after auto')
    expect(lastReply(agent.transcript(a)!)).toEqual({ model: OPUS, effort: 'medium' })
    expect(savedIn(b)).toEqual(other)
  })

  it('claude: a start and a resume take --effort, else the home\'s per-model level, else medium, never a top-level effortLevel', async () => {
    const a = await on!.account('claude')
    on!.prefers(a, OPUS, 'low')
    const flagged = await launched(a, { effort: 'xhigh' })
    expect(lastReply(flagged.transcript(a)!)).toEqual({ model: OPUS, effort: 'xhigh' })
    expect(await claudeResumedByHand(flagged, a, ['--effort', 'xhigh'])).toEqual([`runs ${OPUS} · xhigh`])
    const plain = await AccountAgent.begin(on!, a)
    expect(lastReply(plain.transcript(a)!)).toEqual({ model: OPUS, effort: 'low' })
    expect(await claudeResumedByHand(plain, a)).toEqual([`runs ${OPUS} · low`])
    // The home's level alone, as an older Claude Code saved it: 2.1.357 never reads it.
    const file = join(a.settings, 'settings.json'), { model: _, modelSettings: __, ...rest } = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...rest, effortLevel: 'low' }))
    expect(await claudeResumedByHand(plain, a)).toEqual([`runs ${OPUS} · medium`])
  })

  it('claude: a resume keeps the last reply\'s model, takes --model over it, and loses a /model with no turn after', async () => {
    const a = await on!.account('claude')
    on!.prefers(a, OPUS, 'high')
    const agent = await AccountAgent.begin(on!, a)
    expect((await typed(agent, '/model sonnet')).at(-1)!.message.content).toBe('<local-command-stdout>Set model to `Sonnet 5.5` and saved as your default for new sessions</local-command-stdout>')
    expect(savedIn(a)).toEqual({ model: 'sonnet', modelSettings: { [OPUS]: { effortLevel: 'high' } } })
    await agent.turn('on sonnet')
    expect(lastReply(agent.transcript(a)!)).toEqual({ model: SONNET, effort: 'high' })
    // The home now names another model, at its own level: the resume runs the conversation's, at the level saved for it (none).
    on!.prefers(a, HAIKU, 'high')
    expect(await claudeResumedByHand(agent, a)).toEqual([`runs ${SONNET} · medium`])
    await typed(agent, '/model haiku')
    expect(await claudeResumedByHand(agent, a)).toEqual([`runs ${SONNET} · medium`])
    const flagged = await launched(a, { model: HAIKU })
    await typed(flagged, '/model sonnet')
    await flagged.turn('on sonnet')
    expect(lastReply(flagged.transcript(a)!)?.model).toBe(SONNET)
    expect(await claudeResumedByHand(flagged, a, ['--model', HAIKU])).toEqual([`runs ${HAIKU} · high`])
  })

  it('claude: each reply records its effort, an ultrathink turn runs at xhigh, and a second session keeps its own level', async () => {
    const a = await on!.account('claude')
    on!.prefers(a, OPUS, 'high')
    mkdirSync(join(a.files, 'skills', 'lowskill'), { recursive: true })
    writeFileSync(join(a.files, 'skills', 'lowskill', 'SKILL.md'), '---\nname: lowskill\ndescription: Says one word.\neffort: low\n---\nSay one word.\n')
    const agent = await AccountAgent.begin(on!, a), other = await AccountAgent.begin(on!, a), file = agent.transcript(a)!
    await agent.turn('ultrathink about this')
    expect(recordsIn(file).some((record) => record.attachment?.type === 'ultrathink_effort')).toBe(true)
    await agent.turn('plain again')
    await agent.turn('/lowskill')
    const skill = recordsIn(file).filter((record) => record.type === 'user').slice(-2)
    expect(skill.map((record) => record.message.content)).toEqual(['<command-message>lowskill</command-message>\n<command-name>/lowskill</command-name>',
      [{ type: 'text', text: `Base directory for this skill: ${join(a.files, 'skills', 'lowskill')}\n\nSay one word.\n` }]])
    expect([skill[0].isMeta, skill[1].isMeta, skill[1].parentUuid, skill[1].promptId]).toEqual([undefined, true, skill[0].uuid, skill[0].promptId])
    await agent.turn('after the skill')
    expect(repliesIn(file).map(({ effort }) => effort)).toEqual(['high', 'xhigh', 'high', 'low', 'high'])
    await typed(agent, '/effort low')
    await other.turn('the other session')
    await agent.turn('at low')
    expect([lastReply(other.transcript(a)!)?.effort, lastReply(file)?.effort]).toEqual(['high', 'low'])
  })

  it('claude: --effort ultracode starts ultracode where its version takes it', async () => {
    const a = await on!.account('claude')
    on!.prefers(a, OPUS, 'high')
    // An agent of the daemon's first, so its Claude Code worker is up: a session typed in while it starts stays held, unbound.
    await AccountAgent.begin(on!, a)
    // 2.1.357 on the stubs: the turn after the start says ultracode began, and runs at xhigh.
    const taken = recordsIn(await startedByHand(a, '2.1.270', ['--effort', 'ultracode']))
    expect(taken.filter((record) => record.type === 'attachment').map((record) => record.attachment)).toContainEqual({ type: 'ultra_effort_enter', reminderType: 'full' })
    expect(taken.findLast((record) => record.type === 'assistant')?.effort).toBe('xhigh')
    // Below 2.1.203 the level is refused, and it starts at the home's.
    const refused = recordsIn(await startedByHand(a, '2.1.200', ['--effort', 'ultracode']))
    expect(refused.some((record) => record.attachment?.type === 'ultra_effort_enter')).toBe(false)
    expect(refused.findLast((record) => record.type === 'assistant')?.effort).toBe('high')
  })

  // Codex 0.172.0 and 0.180.0 on the stubs (probe-resume-flags.sh, run-3): a resume restores the thread's model and effort
  // (merge_persisted_resume_metadata) only when its launch names none of a model, a provider or an effort. Harness always
  // names the provider, so its resume ran the home's config.toml.
  it('codex: a resume restores the thread\'s model and effort only when its launch names no model, provider or effort', async () => {
    codexAt('0.180.0')
    const a = await on!.account('codex')
    on!.prefers(a, 'gpt-5.5-codex', 'high')
    const agent = await AccountAgent.begin(on!, a)
    // From 0.172.0 a turn's context names its effort as `effort`, never `reasoning_effort`.
    const [context] = codexSettingsIn(agent, a)
    expect([context.payload.model, context.payload.effort, 'reasoning_effort' in context.payload]).toEqual(['gpt-5.5-codex', 'high', false])
    renamed(a, 'gpt-5.5-mini', 'low')
    // A provider named, as Harness's launch always names one: the home's config.toml.
    expect(await resumedByHand(agent, a, ['-c', 'model_provider="openai"'])).toEqual(['runs gpt-5.5-mini · low'])
    // So Harness's restart passes the thread's model and effort itself now (#6038).
    expect(await restartedCodex(agent)).toEqual(['runs gpt-5.5-codex · high'])
    expect(await resumedByHand(agent, a)).toEqual(['runs gpt-5.5-codex · high'])
    expect(await resumedByHand(agent, a, ['-m', 'gpt-5.5-nano', '-c', 'model_reasoning_effort="xhigh"'])).toEqual(['runs gpt-5.5-nano · xhigh'])
    expect(await resumedByHand(agent, a, ['-m', 'gpt-5.5-nano'])).toEqual(['runs gpt-5.5-nano · low'])
    expect(await resumedByHand(agent, a, ['-c', 'model_reasoning_effort="xhigh"'])).toEqual(['runs gpt-5.5-mini · xhigh'])
  })

  // 0.180.0 on the stubs (out/picks): a pick before the thread's first turn leaves no record (there is no rollout yet), and
  // that turn runs it; once the thread has had a turn, each pick writes `thread_settings_applied`, which a resume restores.
  it('codex: a pick writes thread_settings_applied once the thread has had a turn, and nothing before', async () => {
    codexAt('0.180.0')
    const a = await on!.account('codex')
    on!.prefers(a, 'gpt-5.5-codex', 'high')
    catalogIn(a)
    const agent = await untouched(a)
    await picked(agent, 4, ['Down', 'Down'], 's')
    expect(codexSettingsIn(agent, a)).toEqual([])
    await agent.turn('after the pick')
    expect(codexSettingsIn(agent, a).map(({ type, payload }) => [type, payload.model, payload.effort])).toEqual([['turn_context', 'gpt-6-luna', 'xhigh']])
    await picked(agent, 2, ['Down'], 's')
    const applied = codexSettingsIn(agent, a).at(-1)!
    expect([applied.type, applied.payload.thread_id, applied.payload.thread_settings.model, applied.payload.thread_settings.reasoning_effort])
      .toEqual(['event_msg', agent.sessionId, 'gpt-6-astra', 'medium'])
    expect(await resumedByHand(agent, a)).toEqual(['runs gpt-6-astra · medium'])
  })

  it('codex: the picker\'s default writes model and model_reasoning_effort to config.toml, its session choice (s) nothing', async () => {
    codexAt('0.180.0')
    const a = await on!.account('codex')
    on!.prefers(a, 'gpt-5.5-codex', 'high')
    catalogIn(a)
    const agent = await AccountAgent.begin(on!, a), file = join(a.settings, 'config.toml'), before = readFileSync(file, 'utf8')
    await picked(agent, 4, ['Down', 'Down'], 's', (screen) => expect(screen).toContain('enter default · s session · esc back'))
    expect(readFileSync(file, 'utf8')).toBe(before)
    await picked(agent, 4, [], 'Enter')
    expect(readFileSync(file, 'utf8')).toBe(before.replace('model = "gpt-5.5-codex"', 'model = "gpt-6-luna"').replace('model_reasoning_effort = "high"', 'model_reasoning_effort = "xhigh"'))
  })
})

/** What a screen says the agent and its subagents run, line by line. */
const runsIn = (screen: string): string[] => screen.match(/(?:subagent \S+ )?runs \S+ · \S+/g) ?? []
/** The values [args] gives [flag], in order. */
const valuesOf = (args: string[], flag: string): string[] => args.flatMap((arg, at) => args[at - 1] === flag ? [arg] : [])
/** The argv of the daemon's last launch: the restart's. */
const lastLaunch = (): string[] => launchesOf(on!.d).at(-1)!.args

/** The daemon's own Claude Code is [version] until the test ends. Renamed over the old one, so no start reads half of it. */
function claudeAt(version: string): void {
  const shim = join(on!.d.binDir, 'claude'), own = readFileSync(shim, 'utf8')
  const at = own.replace('m.run("claude", {', `m.run("claude", {"version":${JSON.stringify(version)},`)
  expect(at).not.toBe(own)
  writeFileSync(`${shim}.new`, at, { mode: 0o755 })
  renameSync(`${shim}.new`, shim)
  // A test that failed has closed its daemon, and its folders with it.
  onTestFinished(() => { if (existsSync(shim)) writeFileSync(shim, own, { mode: 0o755 }) })
}

/** Accounts A and B as #6038's proofs have them: A runs Opus at high, B Haiku at low. In each, the subagent `scout` runs
 *  Sonnet, and `mate` has no definition. */
async function twoAccounts(): Promise<{ a: TestAccount; b: TestAccount }> {
  const a = await on!.account('claude'), b = await on!.account('claude')
  on!.prefers(a, OPUS, 'high')
  on!.prefers(b, HAIKU, 'low')
  for (const { files } of [a, b]) {
    mkdirSync(join(files, 'agents'), { recursive: true })
    writeFileSync(join(files, 'agents', 'scout.md'), `---\nname: scout\ndescription: Scouts.\nmodel: ${SONNET}\n---\nScout.\n`)
  }
  return { a, b }
}

/** [agent]'s turns that start `scout` and `mate`, each ended at once, and their wrap-ups written. */
async function withSubagents(agent: AccountAgent): Promise<void> {
  for (const name of ['scout', 'mate']) writeFileSync(join(on!.d.root, `${name}.release`), '')
  await agent.turn('!spawn scout')
  await agent.turn('!spawn mate')
  await until('both wrap-ups', () => ['scout', 'mate'].every((name) => readFileSync(agent.transcript(agent.a)!, 'utf8').includes(`${name} found 3 files`)), 30_000, 20)
}

/** What [agent] says it runs once it runs on [at] with one engine, as its switch, of whichever kind, left it. */
const ranOn = (agent: AccountAgent, at: TestAccount): Promise<string[]> => until(`${agent.id} on the other account`, async () => {
  if ((await agent.row())[agent.engine === 'claude' ? 'claudeHome' : 'codexHome'] !== at.home || agent.engines().length !== 1) return null
  const said = runsIn(await agent.screen())
  return said.length ? said : null
}, 120_000, 50)

/** What [agent] says it runs once it is back on its conversation, in the pane its row names now: after a resume or a reboot. */
const backOn = (agent: AccountAgent): Promise<string[]> => until(`${agent.id} back`, async () => {
  const row = await agent.row()
  if (row?.status !== 'active' || row.sessionId !== agent.sessionId || !row.tmuxPane) return null
  const said = runsIn(await on!.d.capture(row.tmuxPane))
  return said.length ? said : null
}, 120_000, 50)

/** A tap that moves [agent] to [to], and what it then says it runs. */
async function tapped(agent: AccountAgent, to: TestAccount): Promise<string[]> {
  const { answer, mark } = await agent.tap({ to: to.id })
  expect(answer).toEqual({ state: 'moving' })
  expect(await agent.ended(mark)).toBeUndefined()
  return ranOn(agent, to)
}

/** [account] called [name], as Settings ▸ Accounts renames one. */
async function called(account: TestAccount, name: string): Promise<void> {
  const { error } = await on!.client.request('accounts_update', { engine: 'claude', action: 'rename', id: account.id, name })
  expect(error).toBeUndefined()
}

/** From here to the end of the test, the daemon is one signed in to a fake backend, as automatic switching needs: it is a
 *  setting of the person's Harness account (accounts/setting.ts). The next test gets a daemon of its own again. */
async function signedInHere(): Promise<void> {
  await on?.close()
  on = undefined
  const backend = await FakeBackend.start(), spec = { machineId: 'a1'.repeat(16), computerId: 'e2e-computer-0000-0000-00000000000a', name: 'machine-a', token: 'e2e-token-machine-a' }
  backend.addMachine(spec)
  const d = await signedInDaemon(backend, spec)
  // Once it is the test's, afterEach clears it, or closes it after a failure.
  let handed = false
  onTestFinished(async () => {
    if (on?.d === d) { await on.close(); on = undefined } else if (!handed) await d.close()
    await backend.close()
  })
  // Where System default keeps Claude Code's conversations, as AccountsDaemon.start has it.
  d.engineConfig.claudeProjectsDir = d.env.CLAUDE_PROJECTS_DIR = join(d.env.HOME!, '.claude', 'projects')
  mkdirSync(d.engineConfig.claudeProjectsDir, { recursive: true, mode: 0o700 })
  await d.start()
  on = await AccountsDaemon.over(d, spec.machineId)
  handed = true
}

/** Each other way an agent goes to [b] but automatic switching. */
const SWITCHES: Record<string, (agent: AccountAgent, b: TestAccount) => Promise<unknown>> = {
  // As `harness switch <agent> --account Work` asks for it (accounts/askByLabel.ts).
  async 'asked by the agent'(agent, b) {
    await called(b, 'Work')
    const { answer } = await agent.tap({ label: 'Work', by: 'agent' })
    expect(answer).toMatchObject({ state: expect.stringMatching(/^(moving|done)$/), account: 'Work' })
  },
  // Move all agents here, as the Desktop's popup asks for it.
  async 'Move all'(_, b) {
    const answer = await on!.client.request('accounts_update', { engine: 'claude', action: 'move', id: b.id, moveId: randomUUID() }, 60_000)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
  },
}

/** E2E_LAUNCHES_OUT=<file>: each test's launches, one JSON line each, for the run of the real CLIs on the stubs (Task 11). */
function launchesKept(): void {
  let launchesFrom = 0
  beforeEach(() => { launchesFrom = launchesOf(on!.d).length })
  afterEach(({ task }) => {
    const out = process.env.E2E_LAUNCHES_OUT
    if (!out || !on) return
    for (const { engine, args } of launchesOf(on.d).slice(launchesFrom)) appendFileSync(out, `${JSON.stringify({ test: task.name, engine, args })}\n`)
  })
}

// #6038: what each restart passes is what the agent's own conversation runs now, read off its file, explicitly. Until the
// fix, a resume runs the level its new home saved for the model, else medium (Task 1), so these fail on the effort or the
// model it then runs. Those that say nothing is passed are as today, and guard the fix.
describe('claude: a restart keeps what the agent runs (#6038)', () => {
  launchesKept()

  it('there and back by tap: the agent and its subagents run what they ran, whatever each account saves', async () => {
    const { a, b } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    await withSubagents(agent)
    const ran = [`runs ${OPUS} · xhigh`, `subagent scout runs ${SONNET} · xhigh`, `subagent mate runs ${OPUS} · xhigh`]
    expect(await tapped(agent, b)).toEqual(ran)
    expect(await tapped(agent, a)).toEqual(ran)
  })

  // At its limit, with automatic switching on, as Settings ▸ Accounts turns it on.
  it('each other way of switching passes it too: automatic', async () => {
    await signedInHere()
    const { a, b } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    expect(await on!.client.request('accounts_update', { action: 'automatic', enabled: true })).toMatchObject({ automatic: true })
    agent.send('!limit weekly')
    await until('its message there', () => agent.said(b, GO_ON) === 1, 120_000, 20)
    expect(await ranOn(agent, b)).toEqual([`runs ${OPUS} · xhigh`])
  })

  it.each(Object.keys(SWITCHES))('each other way of switching passes it too: %s', async (way) => {
    const { a, b } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    await SWITCHES[way](agent, b)
    expect(await ranOn(agent, b)).toEqual([`runs ${OPUS} · xhigh`])
  })

  it('a plain restart at max: max again', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort max')
    await agent.turn('at max')
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · max`])
  })

  it('a resume of a stopped agent at max: max again', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a), { client, d } = on!
    await typed(agent, '/effort max')
    await agent.turn('at max')
    expect((await client.request('agent_delete', { agentId: agent.id }, 60_000)).error).toBeUndefined()
    await until('the agent to stop', async () => (await agent.row())?.status === 'stopped', 60_000, 50)
    const from = d.log().length, resumed = await client.request('agent_resume', { agentId: agent.id }, 90_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
    await agent.bound(from)
    expect(runsIn(await agent.screen())).toEqual([`runs ${OPUS} · max`])
  })

  // Two sessions on one home: the second's `/effort low` saves low there, which the first never ran (spec note 1).
  it('a reboot: each agent comes back at what it ran', async () => {
    const { a } = await twoAccounts(), { d } = on!
    const first = await AccountAgent.begin(on!, a), second = await AccountAgent.begin(on!, a)
    await typed(first, '/effort xhigh')
    await first.turn('at xhigh')
    await typed(second, '/effort low')
    await typed(second, '/effort max')
    await second.turn('at max')
    on!.client.close()
    await d.stop()
    await d.tmux.run('kill-server')
    await d.start()
    on!.client = await LocalClient.connect(d)
    await until('the accounts service', () => on!.list(), 60_000)
    expect([await backOn(first), await backOn(second)]).toEqual([[`runs ${OPUS} · xhigh`], [`runs ${OPUS} · max`]])
  })

  it('the newest choice wins, at this restart and the next', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    await agent.turn('at xhigh again')
    await typed(agent, '/effort high')
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · high`])
    await typed(agent, '/effort max')
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · max`])
  })

  it('a subagent at another effort is never the agent\'s', async () => {
    const { a, b } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    writeFileSync(join(on!.d.root, 'scout.release'), '')
    await agent.turn('!spawn scout effort=low')
    await until('its wrap-up', () => readFileSync(agent.transcript(a)!, 'utf8').includes('scout found 3 files'), 30_000, 20)
    expect((await tapped(agent, b))[0]).toBe(`runs ${OPUS} · xhigh`)
  })

  // #6412: in no record, and the turn's reply after it still says the level before: only the agent's own row has it.
  it('a level chosen in the last turn, with none after it', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort high')
    agent.send('!until chosen')
    await until('the turn at work', async () => (await agent.screen()).includes('Vibing') || null, 20_000, 50)
    agent.send('/effort max')
    await until('the level on the agent\'s row', async () => String((await agent.row()).selectedModel).endsWith('@max') || null, 10_000, 50)
    const answered = repliesIn(agent.transcript(a)!).length
    writeFileSync(join(on!.d.root, 'chosen.release'), '')
    await until('the turn\'s own reply', () => repliesIn(agent.transcript(a)!).length > answered || null, 20_000, 50)
    expect(lastReply(agent.transcript(a)!)).toEqual({ model: OPUS, effort: 'high' })
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · max`])
    expect(String((await agent.row()).selectedModel)).toMatch(/@max$/)
  })

  // With no effort record, the level the newest turn ran at. A's level is high by then, as another session on
  // it saved it.
  it('one ultrathink turn among the last replies doesn\'t count', async () => {
    const { a } = await twoAccounts()
    on!.prefers(a, OPUS, 'medium')
    const agent = await AccountAgent.begin(on!, a)
    for (const text of ['second', 'third', 'fourth']) await agent.turn(text)
    await agent.turn('ultrathink about this')
    expect(repliesIn(agent.transcript(a)!).map(({ effort }) => effort)).toEqual(['medium', 'medium', 'medium', 'medium', 'xhigh'])
    on!.prefers(a, OPUS, 'high')
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · medium`])
  })

  it('auto: the level the newest turn since it ran at', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort auto')
    await agent.turn('at auto')
    await agent.turn('at auto again')
    expect(lastReply(agent.transcript(a)!)).toEqual({ model: OPUS, effort: 'medium' })
    on!.prefers(a, OPUS, 'high')
    expect(await agent.restarted()).toEqual([`runs ${OPUS} · medium`])
  })

  // A stated limit (spec note 3): it then runs its new home's level.
  it('auto with no reply since: nothing is passed', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    await typed(agent, '/effort auto')
    await agent.restarted()
    expect(valuesOf(lastLaunch(), '--effort')).toEqual([])
  })

  // CLAUDE_ULTRACODE_MIN_VERSION is 2.1.209 (engines/claude/runtimeProfile.ts): below it Harness passes xhigh, though 2.1.205
  // takes ultracode itself (from 2.1.203).
  it('ultracode where its Claude Code takes it (2.1.270), xhigh where it doesn\'t (2.1.205)', async () => {
    const { a } = await twoAccounts()
    const taken = await AccountAgent.begin(on!, a)
    await typed(taken, '/effort ultracode')
    await taken.turn('in ultracode')
    expect(await taken.restarted()).toEqual([`runs ${OPUS} · ultracode`])
    claudeAt('2.1.205')
    const older = await AccountAgent.begin(on!, a)
    await typed(older, '/effort ultracode')
    await older.turn('in ultracode')
    expect(recordsIn(older.transcript(a)!).findLast((record) => record.type === 'assistant')?.version).toBe('2.1.205')
    expect(await older.restarted()).toEqual([`runs ${OPUS} · xhigh`])
  })

  // Claude Code's own resume loses it (spec note 4).
  it('a /model with no turn after: that model', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await typed(agent, '/model sonnet')
    expect(await agent.restarted()).toEqual([`runs ${SONNET} · high`])
    expect(valuesOf(lastLaunch(), '--model')).toEqual(['sonnet'])
  })

  // A reply records the model its turn ran, never opusplan, which runs Opus in plan mode and Sonnet outside it: with no
  // --model, the real 2.1.357's resume read Sonnet 5.6 (Builder07).
  it('a launch on opusplan: opusplan again, its effort the file\'s', async () => {
    const { a } = await twoAccounts(), agent = await launched(a, { model: 'opusplan' })
    expect(lastReply(agent.transcript(a)!)?.model).toBe(SONNET)
    await typed(agent, '/effort xhigh')
    expect(await agent.restarted()).toEqual(['runs opusplan · xhigh'])
    expect([valuesOf(lastLaunch(), '--effort'), valuesOf(lastLaunch(), '--model')]).toEqual([['xhigh'], ['opusplan']])
  })

  it('a launch on opusplan, then a /model and a turn: the pick, not opusplan', async () => {
    const { a } = await twoAccounts(), agent = await launched(a, { model: 'opusplan' })
    await typed(agent, '/effort xhigh')
    await typed(agent, '/model sonnet')
    await agent.turn('on sonnet')
    expect(await agent.restarted()).toEqual([`runs ${SONNET} · xhigh`])
    expect(valuesOf(lastLaunch(), '--model')).not.toContain('opusplan')
  })

  // An account on its own key through a proxy: each reply records the proxy's own id, here Bedrock's, which the fake's reply
  // takes from the launch. Claude Code resumes on a reply's model, and a subscription can't run that id, so a switch keeps
  // the launch's own --model, as before #6038.
  it('a last reply on a proxy\'s own id: a switch keeps the launch\'s --model, and passes the file\'s effort', async () => {
    const bedrock = 'us.anthropic.claude-opus-4-6-v1:0'
    const { a, b } = await twoAccounts(), agent = await launched(a, { model: bedrock })
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    expect(lastReply(agent.transcript(a)!)).toEqual({ model: bedrock, effort: 'xhigh' })
    await tapped(agent, b)
    expect([valuesOf(lastLaunch(), '--effort'), valuesOf(lastLaunch(), '--model')]).toEqual([['xhigh'], [bedrock]])
  })

  // A turn after it, as the end of the test deletes the agent, which reads its conversation for that.
  it('no record yet: nothing is passed', async () => {
    const { a } = await twoAccounts(), agent = await created(a)
    await agent.restarted()
    expect([valuesOf(lastLaunch(), '--effort'), valuesOf(lastLaunch(), '--model')]).toEqual([[], []])
    await agent.turn('after it')
  })

  it('an unknown effort or a model of another shape in the file: not passed', async () => {
    const { a } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    expect((await typed(agent, '/effort turbo')).at(-1)!.message.content).toMatch(/^<local-command-stdout>Unknown option: turbo\./)
    await typed(agent, '/model a$b')
    await agent.restarted()
    expect(lastLaunch().filter((arg) => arg.includes('turbo') || arg.includes('a$b'))).toEqual([])
  })

  it('the file wins over a saved choice: its --model and --effort go', async () => {
    const { a } = await twoAccounts(), agent = await launched(a, { model: HAIKU, effort: 'low' })
    await typed(agent, '/effort xhigh')
    await agent.restarted()
    expect([valuesOf(lastLaunch(), '--effort'), valuesOf(lastLaunch(), '--model')]).toEqual([['xhigh'], []])
  })

  it('a saved choice still passes when the file holds nothing', async () => {
    const { a } = await twoAccounts(), agent = await created(a, { model: HAIKU, effort: 'low' })
    await agent.restarted()
    expect([valuesOf(lastLaunch(), '--effort'), valuesOf(lastLaunch(), '--model')]).toEqual([['low'], [HAIKU]])
    await agent.turn('after it')
  })

  // Harness sets up its own hooks and permissions in a home at its first launch there, so B has had one before.
  it('no account\'s settings.json changes, byte for byte, across a switch there and back', async () => {
    const { a, b } = await twoAccounts(), agent = await AccountAgent.begin(on!, a)
    await AccountAgent.begin(on!, b)
    await typed(agent, '/effort xhigh')
    await agent.turn('at xhigh')
    const bytes = (): Buffer[] => [a, b].map(({ settings }) => readFileSync(join(settings, 'settings.json')))
    const before = bytes()
    await tapped(agent, b)
    await tapped(agent, a)
    expect(bytes()).toEqual(before)
  })
})

const GPT_CODEX = 'gpt-5.5-codex', GPT_MINI = 'gpt-5.5-mini', GPT_NANO = 'gpt-5.5-nano', LUNA = 'gpt-6-luna'

/** Codex accounts A and B as #6038's proofs have them, on Codex 0.180.0: A runs GPT-5.5-Codex at high, B GPT-5.5-mini at low.
 *  A keeps the catalog its `/model` lists. */
async function twoCodexAccounts(): Promise<{ a: TestAccount; b: TestAccount }> {
  codexAt('0.180.0')
  const a = await on!.account('codex'), b = await on!.account('codex')
  on!.prefers(a, GPT_CODEX, 'high')
  on!.prefers(b, GPT_MINI, 'low')
  catalogIn(a)
  return { a, b }
}

/** [agent]'s thread on GPT-6-Luna at xhigh, which no account names: picked for this session alone (`s`), after its first
 *  turn, and a turn on it. */
async function onLuna(agent: AccountAgent): Promise<void> {
  await picked(agent, 4, ['Down', 'Down'], 's')
  await agent.turn('on luna')
}

/** The window's own restart of [agent], once its launch is in: that launch's argv. For a thread with no turn, whose resume
 *  says nothing it runs. */
async function restartLaunched(agent: AccountAgent): Promise<string[]> {
  const before = launchesOf(on!.d).length, answer = await on!.client.request('agent_restart', { agentId: agent.id }, 90_000)
  expect(answer.error, JSON.stringify(answer)).toBeUndefined()
  await until('the restart\'s launch', () => launchesOf(on!.d).length > before, 60_000, 50)
  return lastLaunch()
}

/** What [args] names of Codex's model and effort: `-m`/`--model`, and a `model_reasoning_effort` setting. */
const codexWordsIn = (args: string[]): string[] => [...valuesOf(args, '-m'), ...valuesOf(args, '--model'), ...args.filter((arg) => arg.startsWith('model_reasoning_effort='))]

// #6038 on Codex 0.180.0: Harness's resume names the provider, so until the fix a resumed thread runs its new home's
// config.toml (Task 2), and these fail on the model or the effort it then runs. Those that say nothing is passed are as
// today, and guard the fix. Automatic switching, an agent's ask and Move all move no Codex agent yet (accounts/shared.ts
// `switchesAgents`), so the other way here is a limit's Switch.
describe('codex: a restart keeps what the agent runs (#6038)', () => {
  launchesKept()

  it('there and back by tap: the agent and its subagents run what they ran, whatever each config.toml names', async () => {
    const { a, b } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    await onLuna(agent)
    await agent.turn(`!spawn scout model=${GPT_NANO}`)
    await agent.turn('!spawn mate')
    const ran = [`runs ${LUNA} · xhigh`, `subagent scout runs ${GPT_NANO} · xhigh`, `subagent mate runs ${LUNA} · xhigh`]
    expect(await tapped(agent, b)).toEqual(ran)
    expect(await tapped(agent, a)).toEqual(ran)
  })

  it('each other way of switching passes it too: at its limit, Switch', async () => {
    const { a, b } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    await onLuna(agent)
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    expect(await ranOn(agent, b)).toEqual([`runs ${LUNA} · xhigh`])
  })

  it('a plain restart: the thread\'s model and effort, not the home\'s', async () => {
    const { a } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    renamed(a, GPT_MINI, 'low')
    expect(await restartedCodex(agent)).toEqual([`runs ${GPT_CODEX} · high`])
  })

  it('a resume of a stopped agent: the thread\'s', async () => {
    const { a } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a), { client } = on!
    expect((await client.request('agent_delete', { agentId: agent.id }, 60_000)).error).toBeUndefined()
    await until('the agent to stop', async () => (await agent.row())?.status === 'stopped', 60_000, 50)
    renamed(a, GPT_MINI, 'low')
    const resumed = await client.request('agent_resume', { agentId: agent.id }, 90_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
    expect(await backOn(agent)).toEqual([`runs ${GPT_CODEX} · high`])
  })

  it('a reboot: each agent comes back at its thread\'s model and effort', async () => {
    const { a } = await twoCodexAccounts(), { d } = on!
    const first = await AccountAgent.begin(on!, a), second = await AccountAgent.begin(on!, a)
    await onLuna(second)
    renamed(a, GPT_MINI, 'low')
    on!.client.close()
    await d.stop()
    await d.tmux.run('kill-server')
    await d.start()
    on!.client = await LocalClient.connect(d)
    await until('the accounts service', () => on!.list(), 60_000)
    expect([await backOn(first), await backOn(second)]).toEqual([[`runs ${GPT_CODEX} · high`], [`runs ${LUNA} · xhigh`]])
  })

  it('a pick with no turn since: the newest wins', async () => {
    const { a } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    await picked(agent, 4, ['Down', 'Down'], 's')
    expect(codexSettingsIn(agent, a).map(({ type, payload }) => [type, payload.type])).toEqual([['turn_context', undefined], ['event_msg', 'thread_settings_applied']])
    expect(await restartedCodex(agent)).toEqual([`runs ${LUNA} · xhigh`])
  })

  it('a subagent at another effort is never the agent\'s', async () => {
    const { a, b } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    await agent.turn(`!spawn scout model=${GPT_NANO} effort=xhigh`)
    expect(await tapped(agent, b)).toEqual([`runs ${GPT_CODEX} · high`, `subagent scout runs ${GPT_NANO} · xhigh`])
  })

  // A pick before the first turn is lost, as today (a stated limit). A turn after it, as the end of the test deletes the agent,
  // which reads its conversation for that.
  it('no rollout yet: nothing is passed', async () => {
    const { a } = await twoCodexAccounts(), agent = await untouched(a)
    expect(codexWordsIn(await restartLaunched(agent))).toEqual([])
    await agent.turn('after it')
  })

  // A level Harness's list doesn't hold, as a later Codex could write: the line is written as its turn's context would be, since
  // the fake runs no such level.
  it('an unknown effort in the rollout: not passed, and the one before it is', async () => {
    const { a } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    const later = { timestamp: new Date().toISOString(), type: 'turn_context', payload: { turn_id: 'later-1', model: GPT_CODEX, effort: 'turbo', collaboration_mode: { mode: 'default' } } }
    appendFileSync(agent.transcript(a)!, `${JSON.stringify(later)}\n`)
    renamed(a, GPT_MINI, 'low')
    expect(await restartedCodex(agent)).toEqual([`runs ${GPT_CODEX} · high`])
    expect(lastLaunch().filter((arg) => arg.includes('turbo'))).toEqual([])
  })

  // Decision 1 (leader, 7990968898): Codex's model and effort words are a restart's alone.
  it('a create passes no model or effort words, as today', async () => {
    const { a } = await twoCodexAccounts(), from = launchesOf(on!.d).length
    await AccountAgent.begin(on!, a)
    const made = launchesOf(on!.d).slice(from).filter(({ engine }) => engine === 'codex')
    expect(made).toHaveLength(1)
    expect(codexWordsIn(made[0].args)).toEqual([])
  })

  // Harness sets up its own trust and hooks in a home at its first launch there, so B has had one before.
  it('no account\'s config.toml changes, byte for byte, across a switch there and back', async () => {
    const { a, b } = await twoCodexAccounts(), agent = await AccountAgent.begin(on!, a)
    await AccountAgent.begin(on!, b)
    await onLuna(agent)
    const bytes = (): Buffer[] => [a, b].map(({ settings }) => readFileSync(join(settings, 'config.toml')))
    const before = bytes()
    await tapped(agent, b)
    await tapped(agent, a)
    expect(bytes()).toEqual(before)
  })
})
