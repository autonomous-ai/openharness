import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { netGuardEnv, readNetGuard } from '../src/testing/dialAppEval/netGuard.js'
import { LocalClient } from './harness/client.js'
import { type IsolatedDaemon, until } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { FakeDial } from './harness/fakeDial.js'
import { signedInDaemon, startFleet } from './harness/fleet.js'
import { defaultHome, transcriptOf } from './harness/movedHomes.js'

const mac = 'e2:e0:00:00:00:03'
const blocked = 'I am blocked on the display choice.'
const resolved = 'Resolved. The spare display works.'

// Chief's app server lives in the disposable home. Its recommendation must be
// distinguishable from the offline fallback, which puts the owner first.
const codex = String.raw`#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const assert = require('node:assert/strict')
const send = value => console.log(JSON.stringify(value))
const threadId = 'watch'
let turn = 0
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { codexHome: process.env.CODEX_HOME } })
  if (method === 'thread/start') {
    assert.equal(turn, 0)
    send({ id, result: { ...params, thread: { id: threadId, ephemeral: params.ephemeral },
      sandbox: { type: params.sandbox === 'read-only' ? 'readOnly' : 'unknown', networkAccess: false } } })
  }
  if (method === 'turn/start') {
    const { data } = JSON.parse(params.input[0].text)
    const { rows } = JSON.parse(data)
    assert.equal(params.threadId, threadId)
    assert.equal(rows.length, 1)
    const [worker] = rows
    const progress = worker.history.filter(event => event.kind === 'progress')
    assert.equal(progress.length, 1)
    const state = turn === 0 ? 'blocked' : 'resolved'
    assert.ok(progress[0].tags.includes(state))
    appendFileSync(__filename + '.reviews', state + '\n', { mode: 0o600 })
    const turnId = String(++turn)
    const issues = turn === 1 ? [{ row: worker.row, kind: 'blocked', options: ['check', 'owner'] }] : []
    send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
    send({ method: 'item/completed', params: { threadId, turnId,
      item: { type: 'agentMessage', text: JSON.stringify({ issues }) } } })
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
  }
})
`

function provision(daemon: IsolatedDaemon) {
  const folder = join(daemon.env.HOME!, '.config', 'harness')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  writeFileSync(join(folder, 'pro-relay.key'), JSON.stringify({ mac, key: 'Lamp_' + 'z'.repeat(32) }), { mode: 0o600 })
  // Start in Good Night. The Pro never opens Talk, requests a refresh or taps the card.
  writeFileSync(join(folder, 'pro-chief-' + mac.replaceAll(':', '') + '.json'),
    JSON.stringify({ version: 1, priority: '', style: '', asleep: true }), { mode: 0o600 })
  writeFileSync(join(daemon.binDir, 'codex'), codex, { mode: 0o755 })
}

async function connectWorker(daemon: IsolatedDaemon, machineId: string) {
  const client = await LocalClient.connect(daemon, { machineId })
  onTestFinished(() => client.close())
  return { daemon, machineId, client }
}

async function startWatch(dial: FakeDial, source: 'local' | 'remote', guard: string) {
  const env = netGuardEnv(guard)
  if (source === 'local') {
    const backend = await FakeBackend.start()
    onTestFinished(() => backend.close())
    const machine = { machineId: 'a1'.repeat(16), computerId: 'e2e-chief-watch', name: 'Studio', token: 'e2e-watch' }
    backend.addMachine(machine)
    const daemon = await signedInDaemon(backend, machine, { ...env, CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dial.path })
    onTestFinished(() => daemon.close())
    provision(daemon)
    await daemon.start()
    await dial.greet()
    return { chief: daemon, ...await connectWorker(daemon, machine.machineId) }
  }

  // Plug the Pro into A after each Desktop has listed the other machine.
  const ports = join(process.env.ADAPTER_DATA_DIR!, 'dials.json')
  writeFileSync(ports, '[]', { mode: 0o600 })
  const fleet = await startFleet({ mutual: true, envA: { ...env, CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: ports }, envB: env })
  onTestFinished(() => fleet.close())
  const { a, b, backend } = fleet
  provision(a.daemon)
  await until('both computers online', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
  for (const { daemon } of [a, b]) {
    const listed = await fetch(`http://127.0.0.1:${daemon.port}/api/machines`, {
      headers: daemon.localHeaders(), signal: AbortSignal.timeout(30_000),
    })
    expect(listed.status).toBe(200)
    await until('machines listed', () => existsSync(join(daemon.dataDir, 'machines.json')), 30_000)
  }
  // B has no USB device. Chief's subscription must wake its devices service by itself.
  const worker = await connectWorker(b.daemon, b.machineId)
  writeFileSync(ports, JSON.stringify([{ serial: 'E2E-PRO', path: dial.path }]))
  await dial.greet()
  // The first observe establishes the cursor. Wait for its renewal before the live turn.
  await until('Chief watching B', () => backend.webConnections(b.machineId).some(id =>
    (backend.webSent.get(id) ?? []).filter(f => f.type === 'harness_device_settings' && f.payload?.__e2e).length >= 2), 30_000)
  return { chief: a.daemon, ...worker }
}

it.each(['local', 'remote'] as const)('pushes a Chief decision before Talk and withdraws it during the same %s turn', async source => {
  const dial = await FakeDial.open({ mac, capabilities: { board: 'pro', chief: 'v2', needs: 'v1', player: 'library-v1' } })
  onTestFinished(() => dial.close())
  const guard = join(process.env.ADAPTER_DATA_DIR!, 'network-' + source + '.jsonl')
  const { chief, daemon, machineId, client } = await startWatch(dial, source, guard)
  await dial.next(m => m.t === 'chief.ready', 15_000, 'paired Chief')
  await dial.next(m => m.t === 'needs' && m.total === 0, 30_000, 'an empty tray')

  const cwd = join(daemon.projectsDir, 'display')
  mkdirSync(cwd)
  const created = await client.request('agent_create', { engine: 'claude', cwd, name: 'Atlas', bypassPermission: true }, 90_000)
  expect(created.error).toBeUndefined()
  const agentId = created.agent.id
  const sessionId = await until('Atlas to bind its conversation', async () => {
    const { agents } = await client.request<{ agents: { id: string; status: string; sessionId?: string }[] }>('agents_list')
    return agents.find(a => a.id === agentId && a.status === 'active')?.sessionId
  }, 60_000, 500)
  await dial.next(m => m.t === 'player.library' && Array.isArray(m.rows) &&
    m.rows.some(row => row.id === agentId && row.machineId === machineId), 60_000, 'Atlas on the Pro')
  await daemon.noAttachLeft('before the live turn')
  client.send('message', { agentId, content: '!hold' })
  await client.waitFor(f => f.type === 'turn_started' && f.agentId === agentId && f.payload?.userMessage === '!hold')

  // Add only assistant records to the fake worker's open transcript. The daemon's
  // reader, recaps process and devices listener carry both changes to Chief.
  const path = transcriptOf('claude', defaultHome(daemon, 'claude'), sessionId)!
  const report = (text: string) => appendFileSync(path, JSON.stringify({
    type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId, cwd,
    message: { id: 'msg_' + randomUUID(), role: 'assistant', model: 'claude-e2e', stop_reason: null,
      content: [{ type: 'text', text }] },
  }) + '\n')
  const start = dial.messages.length
  report(blocked)
  const tray = await dial.next(m => m.t === 'needs' && m.total === 1, 25_000, 'the Chief decision', start)
  expect(tray.items).toHaveLength(1)
  const [card] = tray.items as Record<string, unknown>[]
  expect(card).toMatchObject({ id: expect.stringMatching(/^c_[a-f0-9]{12}$/), agentId, name: 'Atlas', engine: 'claude',
    kind: 'card', where: 'Chief', text: blocked + ' Request a progress check?' })
  expect(card.ring).toBeUndefined()
  expect(card.take).toBeUndefined()
  expect(await dial.next(m => m.t === 'chief.focus' && m.row === card.id, 15_000, 'the same decision in focus', start))
    .toMatchObject({ kind: 'question', line: card.text, count: 1 })

  const recovery = dial.messages.length
  report(resolved)
  expect(await dial.next(m => m.t === 'needs' && m.total === 0, 25_000, 'the decision withdrawn', recovery))
    .toMatchObject({ items: [] })
  await dial.next(m => m.t === 'chief.focus' && m.row === '' && m.count === 0, 15_000, 'the cleared focus', recovery)
  expect(readFileSync(join(chief.binDir, 'codex.reviews'), 'utf8')).toBe('blocked\nresolved\n')
  expect(client.frames.some(f => f.type === 'turn_ended' && f.agentId === agentId)).toBe(false)
  expect(dial.messages.some(m => m.t === 'chief.cue' || m.t === 'question')).toBe(false)
  const { loaded, attempts } = readNetGuard(guard)
  expect(loaded.map(p => p.process)).toEqual(expect.arrayContaining(['core', 'devices']))
  expect(attempts).toEqual([])
})
