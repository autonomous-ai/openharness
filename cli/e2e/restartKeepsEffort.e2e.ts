/**
 * A restart keeps the model and effort the agent runs now (#6038). First, the fakes run as the real CLIs did on the stubs:
 * real Claude Code 2.1.357 in a container with no network, made-up homes and a local stub (the #6038 kit), each rule below
 * read off those runs. Every account is made up.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { AccountAgent, AccountsDaemon, type Json, type TestAccount } from './harness/accounts.js'
import { fakeEngineShim, until } from './harness/daemon.js'
import { transcriptOf } from './harness/movedHomes.js'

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

/** A Claude Code agent on [a] whose launch names [launch]'s model and effort (its `launchModel`), its first turn done. */
async function launched(a: TestAccount, launch: { model?: string; effort?: string }): Promise<AccountAgent> {
  const { client, d } = on!, cwd = join(d.projectsDir, `launched-${Date.now()}`), name = `launched-${launch.model ?? ''}-${launch.effort ?? ''}`
  mkdirSync(cwd)
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name, claudeHome: a.home, ...launch }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const agent = await AccountAgent.named(on!, a, name)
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
    expect(await flagged.restarted()).toEqual([`runs ${OPUS} · xhigh`])
    const plain = await AccountAgent.begin(on!, a)
    expect(lastReply(plain.transcript(a)!)).toEqual({ model: OPUS, effort: 'low' })
    expect(await plain.restarted()).toEqual([`runs ${OPUS} · low`])
    // The home's level alone, as an older Claude Code saved it: 2.1.357 never reads it.
    const file = join(a.settings, 'settings.json'), { model: _, modelSettings: __, ...rest } = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...rest, effortLevel: 'low' }))
    expect(await plain.restarted()).toEqual([`runs ${OPUS} · medium`])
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
    expect(await agent.restarted()).toEqual([`runs ${SONNET} · medium`])
    await typed(agent, '/model haiku')
    expect(await agent.restarted()).toEqual([`runs ${SONNET} · medium`])
    const flagged = await launched(a, { model: HAIKU })
    await typed(flagged, '/model sonnet')
    await flagged.turn('on sonnet')
    expect(lastReply(flagged.transcript(a)!)?.model).toBe(SONNET)
    expect(await flagged.restarted()).toEqual([`runs ${HAIKU} · high`])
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
})
