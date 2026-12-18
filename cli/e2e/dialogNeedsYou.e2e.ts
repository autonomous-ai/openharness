/**
 * A dialog an engine waits on the person for is Needs you, end to end (#5479, docs/plans/2026-12-15-dialog-needs-you-design.md):
 * Claude Code's account dialog reaches the window as a needs-you by its kind, with none of its words, `harness show`
 * and `harness ps` say `needs you · <line>`, and Esc in the pane clears it. The fake engine's `!account` draws the
 * dialog with a fake address for each account (harness/fakeEngine.mjs), which no frame and no log line may hold.
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'

const EMAIL = 'dana@example.com'
const LINE = 'Choose a Claude account'

/** `harness <args>` as a person's shell runs it: not a terminal, so plain text. */
function harness(d: IsolatedDaemon, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: '' }, stdio: ['ignore', 'pipe', 'pipe'],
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
async function create(daemon: IsolatedDaemon, client: LocalClient, folder: string): Promise<Record<string, any>> {
  const cwd = join(daemon.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
  expect(created.error, `${folder}: ${JSON.stringify(created)}`).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}

describe('an engine waits on a dialog', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })
  const fresh = async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
    await d.start()
    return d
  }

  it('claude: the account dialog reaches the window as needs-you with its kind and none of its words, show and ps say needs you, and Esc in the pane clears it (#5479)', async () => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, 'account')
    const name = String(agent.name)

    const asked = client.next((frame: Frame) => frame.type === 'commander_question' && frame.agentId === agent.id
      && frame.payload?.dialog === 'account' && frame.payload?.questions?.length === 0, 15_000, 'commander_question with the account dialog')
    client.send('message', { agentId: agent.id, content: '!account' })
    const { requestId, line } = payloadOf(await asked)
    // The frame carries Harness's own line for the kind, so an app shows it without knowing the kind (#5694).
    expect(line).toBe(LINE)
    expect(await d.capture(agent.tmuxPane)).toContain(EMAIL)

    // It reads as needs-you, even with its turn open, and in the client's line, never the dialog's words.
    const shown = await harness(d, ['show', name])
    expect(shown.code, shown.err).toBe(0)
    expect(shown.out.split('\n')[0]).toContain(`needs you · ${LINE}`)
    const listed = await harness(d, ['ps'])
    expect(listed.code, listed.err).toBe(0)
    const lines = listed.out.split('\n')
    const at = lines.findIndex((line) => line.startsWith(`${name} `))
    expect(at, listed.out).toBeGreaterThan(-1)
    expect(lines[at]).toMatch(/ needs-input /)
    expect(lines[at + 1]).toBe(`  needs you · ${LINE}`)

    // Esc in the pane closes it, under the same request id, and the turn goes on to its end.
    const closed = client.next((frame) => frame.type === 'commander_question_close' && frame.payload?.requestId === requestId, 10_000, 'commander_question_close')
    const ended = client.next((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id, 45_000, 'turn_ended')
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Escape')
    await closed
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('(account kept)')
    const after = await harness(d, ['show', name])
    expect(after.code, after.err).toBe(0)
    expect(after.out).not.toContain('needs you')

    // No word of the dialog left the pane: no frame the window was sent, no line the daemon logged.
    expect(JSON.stringify(client.frames)).not.toContain(EMAIL)
    expect(d.log()).not.toContain(EMAIL)
    client.close()
  })
})
