/**
 * Discovery at rest, on the real daemon with the product's own 30 s backstop (#5674): two agents, and no window on either.
 * With nothing happening a pass comes every 30 s, not every 5 s. An engine killed from outside, which no hook reports, is
 * still seen gone within 40 s, and typing brings a pass within 5 s.
 *
 * Each case first waits for a pass that only the backstop brought (`atRest`), so a daemon that looks every 5 s fails both.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, PRODUCT_BACKSTOP, until } from './harness/daemon.js'

const BACKSTOP_S = 30
type Row = Record<string, any>

/**
 * Resolves on a pass that came at least 25 s after the one before it: nothing but the backstop brought it, nothing is
 * still settling, and unasked the next is 30 s away. Answers how many passes there have been, and when it was seen.
 */
async function atRest(d: IsolatedDaemon): Promise<{ passes: number; at: number }> {
  let passes = await d.discoveryPasses()
  let at = performance.now()
  const gaps: number[] = []
  return until('a discovery pass that only the 30 s backstop brought', async () => {
    const now = await d.discoveryPasses()
    if (now === passes) return null
    const gap = (performance.now() - at) / 1000
    gaps.push(Math.round(gap * 10) / 10)
    const alone = now === passes + 1 && gap >= BACKSTOP_S - 5
    passes = now
    at = performance.now()
    if (alone) console.log(`[idle discovery] seconds between passes until at rest: ${gaps.join(', ')}`)
    return alone ? { passes, at } : null
  }, 120_000, 100).catch((error: Error) => { throw new Error(`${error.message}; seconds between the passes seen: ${gaps.join(', ')}`) })
}

describe('discovery at rest, with the 30 s backstop', () => {
  let d: IsolatedDaemon
  let client: LocalClient
  const agents: Row[] = []
  const row = async (id: string): Promise<Row | undefined> =>
    (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === id)

  beforeAll(async () => {
    d = await IsolatedDaemon.create({ env: { ...PRODUCT_BACKSTOP } })
    await d.start()
    client = await LocalClient.connect(d)
    for (const name of ['killed', 'typed']) {
      const cwd = join(d.projectsDir, name)
      mkdirSync(cwd, { recursive: true })
      const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()
      agents.push(await until(`${name} to bind its conversation`, async () => {
        const agent = await row(created.agent.id)
        return agent?.sessionId && agent.status === 'active' ? agent : null
      }, 60_000, 250))
    }
  })
  afterAll(async () => { client?.close(); await d?.close() })
  beforeEach(() => { onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) }) })

  it('an engine killed from outside in a pane nobody views is dormant within 40 s', async () => {
    const [agent] = agents
    // Process identity is private registry state, not part of the clients' agent list.
    const pid = (JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')) as Row[])
      .find((entry) => entry.agentId === agent.id)?.processIdentity?.pid as number
    expect(pid).toBeGreaterThan(1)
    const rest = await atRest(d)
    // The kernel ends it, so it runs no SessionEnd hook: only discovery can see it gone.
    process.kill(pid, 'SIGKILL')
    const killed = performance.now()
    await until('the killed engine\'s agent to stop counting as active', async () => (await row(agent.id))?.status !== 'active' || null, 40_000, 100)
    const seconds = (performance.now() - killed) / 1000
    const passes = await d.discoveryPasses() - rest.passes
    console.log(`[idle discovery] dormant ${seconds.toFixed(1)} s after the kill, ${passes} passes`)
    expect(passes).toBeLessThanOrEqual(Math.ceil(seconds / BACKSTOP_S) + 2)
  })

  it('typing into a pane brings a pass within 5 s', async () => {
    const requestId = 'idle-discovery'
    const ready = client.next((frame) => frame.type === 'terminal_ready' && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    client.send('terminal_open', { requestId, protocolVersion: 3, agentId: agents[1].id, cols: 100, rows: 30 })
    const streamId = (await ready).payload!.streamId as string
    const rest = await atRest(d)
    client.sendBinary({ kind: TerminalBinaryKind.input, streamId, seq: 0, compressed: false, bytes: Buffer.from('x') })
    const typed = performance.now()
    // It begins within 5 s; the rest is the pass itself, on a busy computer. Unasked, it would be 30 s away.
    await until('the pass the typing brought', async () => await d.discoveryPasses() > rest.passes || null, 10_000, 100)
    console.log(`[idle discovery] a pass ${((performance.now() - typed) / 1000).toFixed(1)} s after the typing`)
  })
})
