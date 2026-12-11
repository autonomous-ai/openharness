/**
 * `harness send --file` on one account (docs/plans/2026-12-09-send-file-design.md), on real daemons: two machines of one
 * account linked over the fake relay (harness/fleet.ts), Agent Messages on, one tab with lead and other on A and builder
 * on B. The lead's pane runs the CLI with a file from A's temporary folder; the recipient's hook gives its model the
 * message, whose last line names the received copy, byte-identical, in the recipient daemon's own data folder. A file the
 * temporary folder holds under a second name (a hard link) is refused before anything is sent.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { accountTempFolders } from '../src/messages/command.js'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

/** `harness <args>` from [pane], as an agent's shell tool runs it. */
function harness(d: IsolatedDaemon, pane: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: pane }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => done({ code: code ?? -1, out, err }))
  })
}

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)
async function create(d: IsolatedDaemon, client: LocalClient, folder: string): Promise<Record<string, any>> {
  const cwd = join(d.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name: folder }, 90_000)
  expect(created.error, `${folder}: ${JSON.stringify(created)}`).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}
const kept = (d: IsolatedDaemon) => until('Agent Messages on for the account', () => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentMessages === true || null } catch { return null }
}, 30_000, 200)
const history = async (client: LocalClient) =>
  (await client.request<{ messages?: Array<Record<string, any>> }>('agent_messages', { action: 'history' }, 30_000)).messages ?? []
/** What A's spool still holds; none once every machine has its copy. */
const spooled = (d: IsolatedDaemon): string[] => {
  try { return readdirSync(join(d.dataDir, 'agent-messages', 'outgoing')) } catch { return [] }
}

describe('harness send --file on one account, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  let lead: Record<string, any>, other: Record<string, any>, builder: Record<string, any>

  beforeAll(async () => {
    fleet = await startFleet({ envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' } })
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    backend.setExperiment('agent_messages', true)
    await Promise.all([kept(a.daemon), kept(b.daemon)])
    onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    lead = await create(a.daemon, onA, 'lead')
    other = await create(a.daemon, onA, 'other')
    builder = await create(b.daemon, onB, 'builder')
    backend.agentMessages = { revision: 1, machines: [{ machineId: a.machineId, name: a.name }, { machineId: b.machineId, name: b.name }],
      tabs: [{ id: 'app', name: 'app', leader: { machineId: a.machineId, agentId: lead.id },
        panes: [{ machineId: a.machineId, agentId: lead.id }, { machineId: a.machineId, agentId: other.id }, { machineId: b.machineId, agentId: builder.id }] }] }
    await until('the lead\'s roster to name the builder', async () => {
      const answer = await onA.request('agent_messages', { action: 'send', pane: lead.tmuxPane }, 40_000)
      if (/^\s*builder\b/m.test(String(answer.roster ?? ''))) return answer
      // Thrown, so a timeout says what the roster named instead.
      throw new Error(JSON.stringify(answer))
    }, 60_000, 1_000)
  }, 300_000)
  afterAll(async () => {
    onA?.close(); onB?.close()
    await fleet?.close()
  })
  beforeEach(() => onTestFailed(() => {
    for (const [name, machine] of [['A', fleet?.a], ['B', fleet?.b]] as const) {
      if (!machine) continue
      console.log(`---- ${name}'s daemon log\n${machine.daemon.log().split('\n').slice(-150).join('\n')}`)
      console.log(`---- ${name}'s hooks\n${machine.daemon.hookLog().split('\n').slice(-40).join('\n')}`)
    }
  }))

  const send = (args: string[]) => harness(fleet.a.daemon, String(lead.tmuxPane), ['send', ...args])
  /**
   * A fresh 1 MiB of random bytes in A's temporary folder, the lead's TMPDIR: inside the account's own only while the run's
   * TMPDIR is (on macOS its default or /tmp, elsewhere /tmp), as `harness send` never takes the folder from TMPDIR.
   */
  const tmpFile = (): { path: string; bytes: Buffer } => {
    const path = join(fleet.a.daemon.env.TMPDIR!, 'build.bin')
    const bytes = randomBytes(1024 * 1024)
    writeFileSync(path, bytes)
    return { path, bytes }
  }

  /**
   * [to], on [machine], at work with a draft in its box: a message then waits for its next tool call, where its hook gives
   * the model the message whole (a working agent with an empty box is typed to instead, #4836).
   */
  async function sendTo(to: Record<string, any>, name: string, machine: 'a' | 'b'): Promise<void> {
    const { daemon } = fleet[machine]
    const client = machine === 'a' ? onA : onB
    const working = client.next((frame: Frame) => frame.type === 'turn_started' && frame.agentId === to.id, 60_000, `${name}'s long turn to start`)
    client.send('message', { agentId: to.id, content: '!work 40' })
    await working
    const draft = 'a draft the person is still writing'
    await daemon.tmux.run('send-keys', '-t', to.tmuxPane, '-l', draft)
    await until('the draft to be drawn', async () => (await daemon.capture(to.tmuxPane)).includes(draft) || null, 15_000, 250)

    const file = tmpFile()
    const sent = await send([name, 'the build', '--file', file.path])
    expect(sent, JSON.stringify(sent)).toMatchObject({ code: 0 })
    const id = new RegExp(`^(\\S+) → ${name}-\\S{4,}: `, 'm').exec(sent.out)?.[1]
    expect(id, sent.out).toBeTruthy()

    const line = await until(`${name}'s hook to give the model the message`, () =>
      daemon.hookLog().split('\n').find((l) => l.includes('PostToolUse context=') && l.includes(String(id))) ?? null, 60_000, 500)
    const context = JSON.parse(line.slice(line.indexOf('context=') + 'context='.length)) as string
    const named = /\nFile: (.+) \(1\.0 MB\)$/.exec(context)
    expect(named, context).not.toBeNull()
    const path = named![1]
    expect(path.startsWith(`${join(daemon.dataDir, 'received')}${sep}`), `${path} under ${daemon.dataDir}`).toBe(true)
    expect(readFileSync(path).equals(file.bytes)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
    }
    await until('A\'s spool to empty', () => spooled(fleet.a.daemon).length === 0 || null, 30_000, 250)
  }

  it('sends a file to a teammate on the other machine', async () => {
    await sendTo(builder, 'builder', 'b')
  })

  it('sends a file to a teammate on the same machine', async () => {
    await sendTo(other, 'other', 'a')
  })

  // A hard link, not a file outside the folder: the isolated root is itself in the temporary folder, and /tmp always
  // counts as one, so on Linux with TMPDIR unset (linux-e2e) every file the test can write is inside it.
  it('refuses a file the temporary folder holds under a second name, and sends nothing', async () => {
    const file = tmpFile()
    const path = join(dirname(file.path), 'build2.bin')
    linkSync(file.path, path)
    try {
      const before = (await history(onA)).length
      const sent = await send(['builder', 'the build', '--file', path])
      expect(sent.code, JSON.stringify(sent)).toBe(1)
      // The account's folders, never the pane's TMPDIR. On Windows the terminal host names the account's, which this
      // test cannot know: only the refusal's shape is checked there.
      if (process.platform === 'win32') expect(sent.err).toMatch(/^Copy the file to the temporary folder \(.+\) first; .+ is not in it\.$/m)
      else expect(sent.err).toContain(`Copy the file to the temporary folder (${accountTempFolders().join(' or ')}) first; ${path} is not in it.`)
      expect((await history(onA)).length).toBe(before)
    } finally {
      // build.bin is one name again, for a test that sends it after this one.
      unlinkSync(path)
    }
  })
})
