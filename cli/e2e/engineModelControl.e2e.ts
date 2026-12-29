/** Real private daemon, tmux, engine workers and RPC; deterministic CLIs, no model accounts. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until, type DaemonOptions } from './harness/daemon.js'
import { harnessdProcesses } from './harness/endurance.js'
import { FakeDial } from './harness/fakeDial.js'

type Engine = 'claude' | 'codex'
const profile = (agent: string, engine: Engine, model: string, effort: string) => `runtime-v1:${agent}:${engine}:${model}@${effort}`

describe('engine model-control workers', () => {
  let daemon: IsolatedDaemon | undefined, client: LocalClient | undefined
  afterEach(async () => { client?.close(); await daemon?.close(); client = undefined; daemon = undefined })
  async function fresh(engine: Engine, options: DaemonOptions = {}) {
    const d = daemon = await IsolatedDaemon.create(options)
    writeFileSync(join(d.engineConfig.codexHome, 'models_cache.json'), readFileSync(join(CLI_ROOT, 'src/lib/__fixtures__/codex-home-0.160/models_cache.json')))
    onTestFailed(() => console.log(d.log()))
    await d.start()
    const c = client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, engine); mkdirSync(cwd, { recursive: true })
    const created = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent = await until('bound engine', async () => (await c.request('agents_list', {})).agents.find((row: any) => row.id === created.agent.id && row.sessionId), 60_000, 100)
    const turn = async (content: string) => {
      const ended = c.next(frame => frame.type === 'turn_ended' && frame.agentId === agent.id, 30_000, content)
      c.send('message', { agentId: agent.id, content }); await ended
    }
    await turn('before model control')
    const commandsPath = join(d.engineConfig.root, 'model-control-commands')
    const commands = () => existsSync(commandsPath) ? readFileSync(commandsPath, 'utf8').trim().split('\n') : []
    // Claude Code's target effort differs from the session's (`high`, which each reply records since #6038): a `/model`
    // keeps the effort, so a target at the same level sends no `/effort`, and the switch would not show both are sent.
    const selected = engine === 'claude' ? profile(agent.id, engine, 'sonnet', 'medium') : profile(agent.id, engine, 'gpt-6-luna', 'high')
    const offered = await c.request('models_list', { agentId: agent.id }, 15_000)
    expect(offered.models.some((option: { id: string }) => option.id === selected)).toBe(true)
    return { d, c, agent, selected, turn, commands, commandsPath }
  }

  it.each([false, true])('switches Claude Code model and effort with inline=%s', async inline => {
    const { d, c, agent, selected, turn, commands } = await fresh('claude', inline ? { env: { HARNESSD_SERVICES: 'none' } } : {})
    // Claude Code's own `/model` list reaches the picker, each row with its line: fresh()'s ask may be answered from the
    // aliases past models()'s 1 s, but the read goes on and fills the cache. Without this a fake that never answered
    // the read passed every test on the aliases.
    await until('Claude Code\'s own model list', async () => (await c.request('models_list', { agentId: agent.id }, 15_000)).models
      ?.some((option: { id: string; description?: string }) => option.id === selected && option.description === 'For everyday tasks'), 15_000, 200)
    const result = await c.request('agent_update', { agentId: agent.id, selectedModel: selected }, 45_000)
    expect(result.error, JSON.stringify(result)).toBeUndefined()
    expect(result.agent.selectedModel).toBe(selected)
    expect(commands()).toEqual(['claude /model sonnet', 'claude /effort medium'])
    const lower = profile(agent.id, 'claude', 'sonnet', 'low')
    const changed = await c.request('agent_update', { agentId: agent.id, selectedModel: lower }, 45_000)
    expect(changed.error, JSON.stringify(changed)).toBeUndefined()
    expect(changed.agent.selectedModel).toBe(lower)
    expect(commands().at(-1)).toBe('claude /effort low')
    await turn('after model control')
    expect(d.coresStarted()).toBe(1)
    expect(!!harnessdProcesses(d).get('engine-claude')).toBe(!inline)
    // Since #4413 a Claude Code list read slower than the worker's 5 s deadline made engine-claude exit and be
    // restarted on every models_list. Inline there is no engine-claude service, so this can only match out of it.
    expect(d.log()).not.toMatch(/service engine-claude started \(pid \d+\) · restart/)
  })

  // #6412: a change made on the dial was refused for every agent that had answered once, and the dial heard nothing.
  it.each(['claude', 'codex'] as const)('a dial changes %s\'s model and effort, and hears a refusal', async engine => {
    const dial = await FakeDial.open()
    try {
      const { d, c, agent, selected, commandsPath, commands } = await fresh(engine, { env: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dial.path } })
      dial.keepGreeting()
      await dial.next((m) => m.t === 'agent' && m.id === agent.id, 60_000, 'the agent on the dial')
      const [model, effort] = selected.split(':').at(-1)!.split('@')
      const from = dial.messages.length
      dial.send({ t: 'agent.update', agentId: agent.id, model, effort })
      await dial.next((m) => m.t === 'agent' && m.id === agent.id && m.model === model && m.effort === effort, 30_000, 'the new level on the dial', from)
      expect((await c.request('agents_list', {})).agents.find((row: any) => row.id === agent.id).selectedModel).toBe(selected)
      expect(dial.messages.slice(from).filter((m) => m.t === 'toast')).toEqual([])
      const typed = existsSync(commandsPath) ? commands().length : 0
      // Words a person has typed and not sent: nothing is typed over them, and the dial says so.
      await d.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', 'half a thought')
      await until('the words in the box', async () => (await d.tmux.run('capture-pane', '-p', '-t', agent.tmuxPane)).includes('half a thought') || null, 10_000, 100)
      dial.send({ t: 'agent.update', agentId: agent.id, model, effort: 'low' })
      const said = await dial.next((m) => m.t === 'toast', 30_000, 'the refusal on the dial', from)
      expect(said.text).toMatch(/^Not changed: .+ is busy\.$/)
      expect(existsSync(commandsPath) ? commands().length : 0).toBe(typed)
    } finally { await dial.close() }
  })

  // #6412: Claude Code writes no record of an `/effort` made in a turn, and the turn's replies go on at the level before.
  it('shows an effort chosen in a turn at once, by the screen or by the turn\'s Stop, and does not go back', async () => {
    const { d, c, agent, turn } = await fresh('claude')
    const level = (row: any) => String(row?.selectedModel).split('@').at(-1), said = (from: number) => c.frames.slice(from)
      .filter((frame: any) => frame.type === 'agent_synced' && frame.payload?.agent?.id === agent.id).map((frame: any) => level(frame.payload.agent))
    const type = async (text: string) => { await d.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', text); await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter') }
    const row = async () => (await c.request('agents_list', {})).agents.find((each: any) => each.id === agent.id)
    const working = async (name: string) => {
      c.send('message', { agentId: agent.id, content: `!until ${name}` })
      await until('the turn at work', async () => (await d.capture(agent.tmuxPane)).includes('Vibing') || null, 20_000, 50)
    }
    expect(level(await row())).toBe('high')
    await working('first')
    const from = c.frames.length
    await type('/effort max')
    await until('the level in the header, the turn still at work', () => said(from).includes('max') || null, 10_000, 20)
    const ended = c.next(frame => frame.type === 'turn_ended' && frame.agentId === agent.id, 30_000, 'the first turn over')
    writeFileSync(join(d.engineConfig.root, 'first.release'), ''); await ended
    await turn('the next one')
    expect(new Set(said(from))).toEqual(new Set(['max']))
    expect(level(await row())).toBe('max')

    // No window, phone or dial watching, so no one reads the screen: the turn's own Stop says it.
    await working('second')
    c.close()
    await type('/effort low')
    await until('its notice drawn', async () => (await d.capture(agent.tmuxPane)).includes('Set effort level to low') || null, 10_000, 50)
    const stops = () => d.log().split('\n').filter(line => / \[hooks\] \S+ turn-stop$/.test(line)).length, before = stops()
    writeFileSync(join(d.engineConfig.root, 'second.release'), '')
    await until('the turn over', () => stops() > before || null, 20_000, 50)
    const again = client = await LocalClient.connect(d)
    await until('the level by the Stop', async () => level((await again.request('agents_list', {})).agents.find((each: any) => each.id === agent.id)) === 'low' || null, 10_000, 50)
  })

  // Its endpoint is in its own environment, which only its hook reads: the hook says it is routed through OpenRouter,
  // never where, and the daemon offers no model of the person's own login for it.
  it('a Claude Code typed in with an OpenRouter endpoint is display-only from its first hook', async () => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => console.log(d.log()))
    await d.start()
    const c = client = await LocalClient.connect(d)
    const typedIn = async (command: string) => {
      const opened = await c.request('agent_create', { engine: 'terminal', cwd: d.projectsDir }, 60_000)
      expect(opened.error, JSON.stringify(opened)).toBeUndefined()
      const tile = await until('the terminal tile', async () => (await c.request('agents_list', {})).agents
        .find((row: any) => row.id === opened.agent.id && row.status === 'active' && row.tmuxPane), 60_000, 100)
      await d.tmux.run('send-keys', '-t', tile.tmuxPane, '-l', command)
      await d.tmux.run('send-keys', '-t', tile.tmuxPane, 'Enter')
      await until(`${command} bound`, async () => (await c.request('agents_list', {})).agents
        .find((row: any) => row.id === tile.id && row.engine === 'claude' && row.sessionId), 60_000, 100)
      const offered = await c.request('models_list', { agentId: tile.id }, 15_000)
      expect(offered.error, JSON.stringify(offered)).toBeUndefined()
      return (offered.models as Array<{ id: string }>).filter(option => option.id.startsWith(`runtime-v1:${tile.id}:claude:`))
    }
    expect(await typedIn('ANTHROPIC_BASE_URL=https://openrouter.ai/api claude')).toEqual([])
    expect((await typedIn('claude')).length).toBeGreaterThan(0)
  })

  it.each(['claude', 'codex'] as const)('revokes an interrupted %s model change, keeps the CLI alive, and makes a retry sent before the worker is back once', async engine => {
    const { d, c, agent, selected, turn, commands, commandsPath } = await fresh(engine, { modelControlGate: true })
    const core = d.corePid(), master = d.pid!, worker = harnessdProcesses(d).get(`engine-${engine}`)!
    const first = engine === 'claude' ? 'claude /model sonnet' : 'codex /model'
    const panePid = (await d.tmux.run('display-message', '-p', '-t', agent.tmuxPane, '#{pane_pid}')).trim()
    const pending = c.request('agent_update', { agentId: agent.id, selectedModel: selected }, 45_000)
    // The native CLI has received the command, but has not answered it. Core must revoke this
    // operation when the engine worker goes, even though the CLI's later answer is still real.
    await until('command reached the engine', () => commands().length > 0 || null, 15_000, 20)
    // Only the master starts a worker again, so with the master held the worker stays away until the test has sent the
    // retry: before, the retry came before or after the new worker's link by chance (#6061).
    process.kill(master, 'SIGSTOP')
    let retry: Promise<any>
    try {
      process.kill(worker, 'SIGKILL')
      const answer = await pending
      expect(answer.error, JSON.stringify(answer)).toBe('ENGINE_RESTARTING')
      writeFileSync(`${commandsPath}.release`, 'continue')
      if (engine === 'codex') {
        const picker = async () => /Select Model|Select a model/.test(await d.capture(agent.tmuxPane))
        await until('still-open picker, with no late digit', picker, 15_000, 100)
        // The user closes an interrupted picker before making a new request. Core never guesses an Escape.
        await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Escape')
        await until('the picker closed', async () => !await picker(), 15_000, 100)
      } else {
        await until('the CLI\'s own late answer', async () => (await d.capture(agent.tmuxPane)).includes('Set model to `Sonnet 5.5`'), 15_000, 100)
      }
      retry = c.request('agent_update', { agentId: agent.id, selectedModel: selected }, 45_000)
      await c.allRead() // the core has the retry, and no worker to make it with
      expect(commands()).toEqual([first]) // nothing more from the interrupted change, nothing yet from the retry
    } finally { process.kill(master, 'SIGCONT') }
    const retried = await retry
    expect(retried.error, JSON.stringify(retried)).toBeUndefined()
    expect(retried.agent.selectedModel).toBe(selected)
    expect(harnessdProcesses(d).get(`engine-${engine}`)).not.toBe(worker)
    await turn('after worker recovery')
    // The retry made its change once. Claude Code's model took from the interrupted one, so the retry types it again only
    // when the new worker has not read that yet.
    if (engine === 'codex') expect(commands()).toEqual([first, first])
    else expect(commands().slice(1).filter(command => command !== first)).toEqual(['claude /effort medium'])
    expect(commands().length).toBeLessThanOrEqual(3)
    expect((await d.tmux.run('display-message', '-p', '-t', agent.tmuxPane, '#{pane_pid}')).trim()).toBe(panePid)
    expect(d.corePid()).toBe(core)
    expect(d.coresStarted()).toBe(1)
  })
})
