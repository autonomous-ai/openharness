import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { harnessdProcesses } from './harness/endurance.js'

/** A message typed whose Enter was held back, as the engine's screen could not be read in between (#5716). */
describe('a message whose Enter was held back', () => {
  let daemon: IsolatedDaemon | undefined, client: LocalClient | undefined
  afterEach(async () => { client?.close(); await daemon?.close(); client = undefined; daemon = undefined })

  it.each(['codex', 'claude'] as const)('%s: is never joined with the next one', async (engine) => {
    const d = daemon = await IsolatedDaemon.create({ submissionGate: true, env: { HARNESSD_SERVICE_HEARTBEAT_TIMEOUT_MS: '60000' } })
    onTestFailed(() => console.log(d.log().split('\n').slice(-60).join('\n')))
    await d.start()
    const c = client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, engine); mkdirSync(cwd, { recursive: true })
    const created = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent = await until('bound engine', async () => (await c.request('agents_list', {})).agents.find((row: any) => row.id === created.agent.id && row.sessionId), 60_000, 100)
    const log = join(d.engineConfig.root, 'submitted-prompts')
    const submitted = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    const ended = c.next(frame => frame.type === 'turn_ended' && frame.agentId === agent.id, 30_000, 'the first turn')
    c.send('message', { agentId: agent.id, content: 'hello' }); await ended
    const worker = harnessdProcesses(d).get(`engine-${engine}`)!
    const first = `the first ask\n${'with many words '.repeat(40)}`.trim()
    c.send('message', { agentId: agent.id, content: first })
    await until('the first message in the box', async () => (await d.capture(agent.tmuxPane)).includes('the first ask') || null, 15_000, 1)
    process.kill(worker, 'SIGSTOP')
    try { await until('its Enter held back', () => /Enter held/.test(d.log()) || null, 90_000, 50) }
    finally { process.kill(worker, 'SIGCONT') }
    c.send('message', { agentId: agent.id, content: 'the second ask' })
    await until('the second ask submitted', () => submitted().some(p => p.includes('the second ask')) || null, 60_000, 50)
    expect(submitted()).toEqual(['hello', first, 'the second ask'])
  })
})
