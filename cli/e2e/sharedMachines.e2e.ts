/**
 * A machine shared across accounts (docs/plans/2026-10-15-share-machine-plan.md), end to end: two real
 * daemons on two accounts at one domain, signed in to the fake backend (harness/fakeBackend.ts).
 *
 * Dee shares her machine with everyone at acme.io; Kim, at acme.io on another account, adds it. Kim's
 * daemon then pins Dee's machine and Dee's daemon trusts Kim's (services/sharedMachines.ts, through the
 * gateway: gateway/sharedTrust.ts), so a window on Kim's computer reaches Dee's machine through the relay,
 * end to end encrypted, as a guest (docs/plans/2026-10-19-guest-machine-sharing-plan.md): its own harnesses
 * and nothing of Dee's, not even her harnesses' events. Neither joins the other's trust group. Dee stopping
 * sharing ends the session and takes the trust back on both sides.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { LocalClient } from './harness/client.js'
import { sourcesCli, until, type IsolatedDaemon } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { signedInDaemon, writeE2ee } from './harness/fleet.js'

/** What a window's `machine_select` of `machineId` through `daemon` comes to: connected, or the code it was closed with. */
async function select(daemon: IsolatedDaemon, machineId: string): Promise<'connected' | number> {
  const ws = new WebSocket(`ws+unix://${daemon.socketPath}:/api/local-ws`)
  return new Promise((resolve) => {
    ws.on('open', () => ws.send(JSON.stringify({ type: 'machine_select', payload: { machineId, localProtocolVersion: 1 } })))
    ws.on('message', (raw) => {
      if ((JSON.parse(raw.toString()) as { type?: string }).type !== 'connected') return
      resolve('connected')
      ws.close()
    })
    ws.on('close', (code) => resolve(code))
    ws.on('error', () => resolve(-1))
  })
}

function e2eFile(daemon: IsolatedDaemon, name: string): unknown[] {
  try { return JSON.parse(readFileSync(join(daemon.dataDir, 'e2e', name), 'utf-8')) as unknown[] } catch { return [] }
}
const roster = (daemon: IsolatedDaemon): string => {
  try { return readFileSync(join(daemon.dataDir, 'e2e', 'group.json'), 'utf-8') } catch { return '' }
}

/** `harness <args>` in a terminal of [daemon]'s person. */
const harness = (daemon: IsolatedDaemon, ...args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
  const child = spawn(process.execPath, [...sourcesCli(), ...args], { env: { ...daemon.env, TMUX_PANE: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { err += chunk })
  child.on('close', (code) => done({ code, out, err }))
})
/** The computers `harness accounts` lists on [daemon]'s. */
async function accountsOn(daemon: IsolatedDaemon): Promise<string[]> {
  const { code, out, err } = await harness(daemon, 'accounts', '--json')
  expect(code, err).toBe(0)
  return JSON.parse(out).machines.map(({ machine }: { machine: string }) => machine)
}

describe('a machine shared across accounts', () => {
  let backend: FakeBackend | null = null
  const daemons: IsolatedDaemon[] = []
  const clients: LocalClient[] = []
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close()
    await Promise.allSettled(daemons.splice(0).map((daemon) => daemon.close()))
    await backend?.close()
    backend = null
  })

  it('is reached from a colleague’s computer once shared and added, as a guest, and no longer once sharing stops', async () => {
    backend = await FakeBackend.start()
    const specs = [
      { machineId: 'd1'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000d1', name: 'dee-studio', token: 'e2e-token-dee', account: 'dee', email: 'dee@acme.io', identity: newIdentity() },
      { machineId: 'c2'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000c2', name: 'kim-mac', token: 'e2e-token-kim', account: 'kim', email: 'kim@acme.io', identity: newIdentity() },
    ]
    for (const spec of specs) {
      const machine: FakeMachine = { ...spec, pub: b64e(spec.identity.pub) }
      backend.addMachine(machine)
      const daemon = await signedInDaemon(backend, machine)
      daemons.push(daemon)
      await writeE2ee(daemon, { 'identity.json': { priv: b64e(spec.identity.priv), pub: b64e(spec.identity.pub) } })
    }
    const [dee, kim] = daemons
    const [deeSpec, kimSpec] = specs
    onTestFailed(() => {
      console.log(`---- Dee's daemon\n${dee.log().split('\n').slice(-80).join('\n')}`)
      console.log(`---- Kim's daemon\n${kim.log().split('\n').slice(-80).join('\n')}`)
    })
    await Promise.all(daemons.map((daemon) => daemon.start()))
    await until('both machines on the relay', () => backend!.nodeUp(deeSpec.machineId) && backend!.nodeUp(kimSpec.machineId), 30_000)
    await until('both shared-machine services ready', () => daemons.every(daemon => daemon.log().includes('[service sharedMachines] connected to the core')), 30_000)

    // Not shared: Kim's computer has no way to Dee's machine.
    expect(await select(kim, deeSpec.machineId)).toBe(4404)
    // Nor do the agents' commands there know it.
    expect(await accountsOn(kim)).toEqual(['kim-mac'])
    expect(await harness(kim, 'switch', 'anyone', '--account', 'Work', '--machine', 'dee-studio')).toEqual({ code: 1, out: '', err: expect.stringContaining('No machine called “dee-studio”') })

    // Dee shares it with everyone at acme.io, from her own window.
    const onDee = await LocalClient.connect(dee, { machineId: deeSpec.machineId })
    clients.push(onDee)
    expect(await onDee.request('shared_machines', { action: 'set', emails: [], sameDomain: true }, 30_000))
      .toMatchObject({ emails: [], sameDomain: true, domain: 'acme.io', members: [] })
    // Listed to Kim, not yet added: still no way there.
    const onKim = await LocalClient.connect(kim, { machineId: kimSpec.machineId })
    clients.push(onKim)
    expect(await select(kim, deeSpec.machineId)).toBe(4404)

    // Kim adds it. Her daemon pins Dee's machine; Dee's, told by the backend, trusts Kim's.
    expect(await onKim.request('shared_machines', { action: 'add', machineId: deeSpec.machineId }, 30_000)).toMatchObject({ ok: true })
    await until('Dee’s machine pinned on Kim’s', () => e2eFile(kim, 'machinePeers.json')
      .some((p) => (p as { machineId: string; shared?: boolean }).machineId === deeSpec.machineId && (p as { shared?: boolean }).shared === true) || null, 30_000)
    await until('Kim’s machine trusted on Dee’s', () => e2eFile(dee, 'paired.json')
      .some((p) => (p as { identityPub: string; shared?: boolean }).identityPub === b64e(kimSpec.identity.pub) && (p as { shared?: boolean }).shared === true) || null, 30_000)

    // A window on Kim's computer reaches Dee's machine as a guest. Dee's own harness is there, and Kim sees none
    // of it: not in the list, not its terminal, not its events.
    const viaKim = await LocalClient.connect(kim, { machineId: deeSpec.machineId })
    clients.push(viaKim)
    const deeHarness = await onDee.request<{ agent?: { id: string } }>('agent_create', { engine: 'terminal' }, 30_000)
    const deeAgent = deeHarness.agent!.id
    await onDee.request('agent_update', { agentId: deeAgent, name: 'Dee’s private notes' }, 30_000)
    expect((await viaKim.request<{ agents?: unknown[] }>('agents_list', {}, 30_000)).agents).toEqual([])
    expect(await viaKim.request('terminal_open', { agentId: deeAgent }, 30_000)).toMatchObject({ error: 'NOT_YOUR_HARNESS' })
    for (const [type, payload] of [['shared_machines', { action: 'get' }], ['e2ee_pairings_list', {}], ['fs_list_dir', { path: '/' }],
      ['sessions_list', {}], ['agent_resume', { agentId: deeAgent }], ['accounts_list', { labels: true }], ['accounts_list', { labels: true, agents: 'all' }],
      ['accounts_switch', { agentId: deeAgent, label: 'System default', by: 'agent' }]] as const) {
      expect(await viaKim.request(type, payload, 30_000), type).toMatchObject({ error: 'GUEST_NOT_ALLOWED' })
    }
    // Nor do the agents' commands on Kim's computer list Dee's, or any of her accounts.
    expect(await accountsOn(kim)).toEqual(['kim-mac'])
    // A harness of its own runs as its own OS account, which this machine's owner has not allowed yet.
    expect(await viaKim.request('agent_create', { engine: 'claude', cwd: '/' }, 60_000)).toMatchObject({ error: 'GUEST_HELPER_REQUIRED' })
    expect(viaKim.frames.some((frame) => JSON.stringify(frame).includes(deeAgent))).toBe(false)
    // The owner reads that guest access is off, and who uses the machine now.
    expect(await onDee.request('shared_machines', { action: 'get' }, 30_000)).toMatchObject({
      sameDomain: true, members: [{ email: 'kim@acme.io', via: 'domain', machines: 1 }], guestAccess: expect.any(String) })
    // She shares a folder of hers with guests; Kim reads where he may start: his workspace, and that folder.
    const project = join(dee.dataDir, 'shared-project')
    mkdirSync(project)
    expect(await onDee.request('shared_machines', { action: 'set_folders', folders: [{ path: project, write: false }] }, 30_000))
      .toMatchObject({ folders: [{ path: project, write: false }] })
    expect(await viaKim.request('guest_folders', {}, 30_000)).toEqual({ requestId: expect.any(String),
      workspace: expect.stringMatching(/\/hg_[0-9a-f]{12}\/work$/), folders: [{ path: project, write: false }] })
    // With write too, he chooses no folder of hers by himself: not one outside it, nor what Git says of one.
    expect(await onDee.request('shared_machines', { action: 'set_folders', folders: [{ path: project, write: true }] }, 30_000))
      .toMatchObject({ folders: [{ path: project, write: true }] })
    symlinkSync('/', join(project, 'way-out'), 'junction')
    for (const type of ['fs_list_dir', 'git_project_info', 'scm_project_info', 'project_preview']) {
      for (const payload of [{ path: '/' }, { path: `${project}/../..` }, { path: join(project, 'way-out') }, { drives: true }]) {
        expect(await viaKim.request(type, payload, 30_000), type).toMatchObject({ error: 'GUEST_NOT_ALLOWED' })
      }
    }
    // Sealed end to end: the relay saw the outer type and never what was in it.
    const relayed = [...backend.webSent.values()].flat().filter((frame) => frame.type === 'agents_list' || frame.type === 'shared_machines' || frame.type === 'guest_folders')
    expect(relayed.some((frame) => frame.type === 'guest_folders')).toBe(true)
    expect(relayed.length).toBeGreaterThanOrEqual(3)
    expect(relayed.every((frame) => !!(frame.payload as { __e2e?: unknown } | undefined)?.__e2e)).toBe(true)

    // Neither account's trust group took in the other's machine.
    expect(roster(dee)).not.toContain(b64e(kimSpec.identity.pub))
    expect(roster(kim)).not.toContain(b64e(deeSpec.identity.pub))

    // Dee stops sharing: Kim's session ends, and the trust goes on both sides.
    expect(await onDee.request('shared_machines', { action: 'set', emails: [], sameDomain: false }, 30_000)).toMatchObject({ sameDomain: false })
    await until('Kim’s window on Dee’s machine closed', () => viaKim.closed || null, 30_000)
    await until('Kim’s machine untrusted on Dee’s', () => !e2eFile(dee, 'paired.json')
      .some((p) => (p as { identityPub: string }).identityPub === b64e(kimSpec.identity.pub)) || null, 30_000)
    await until('Dee’s machine unpinned on Kim’s', () => !e2eFile(kim, 'machinePeers.json')
      .some((p) => (p as { machineId: string }).machineId === deeSpec.machineId) || null, 30_000)
    expect(await select(kim, deeSpec.machineId)).not.toBe('connected')
  }, 240_000)
})
