import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { IsolatedDaemon } from './harness/daemon.js'
import { FakeDial } from './harness/fakeDial.js'
import { LocalClient } from './harness/client.js'
import { startFleet } from './harness/fleet.js'

// A real devices process, with no microphone input and no request to the relay.
it('offers Chief on the paired Pro without changing older firmware', async () => {
  const mac = 'e2:e0:00:00:00:03'
  const dial = await FakeDial.open({ mac, capabilities: { board: 'pro', player: 'v1', glass: 'v1' } })
  const daemon = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dial.path } })
  try {
    const home = daemon.env.HOME!
    const folder = join(home, '.config', 'harness')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, 'pro-relay.key'), JSON.stringify({ mac, key: 'Lamp_' + 'z'.repeat(32) }), {
      mode: 0o600,
    })
    await daemon.start()
    await dial.greet()
    dial.send({ t: 'machines.list' })
    await dial.next((m) => m.t === 'machines.end', 15000, 'machines')
    expect(dial.messages.some((m) => m.t === 'chief.ready')).toBe(false)
    const start = dial.messages.length
    dial.send({
      t: 'hello',
      product: 'harness',
      proto: 3,
      mac,
      board: 'pro',
      fw: 'prototype',
      chief: 'v1',
      player: 'v1',
    })
    const welcome = await dial.next((m) => m.t === 'welcome', 15000, 'welcome', start)
    const ready = await dial.next((m) => m.t === 'chief.ready', 15000, 'paired chief', start)
    expect(dial.messages.indexOf(ready)).toBeGreaterThan(dial.messages.indexOf(welcome))
  } finally {
    await daemon.close()
    await dial.close()
  }
})

// An actual child process under Chief's disposable home. The answer proves the request
// reached the isolated app server, without a microphone, real login or model service.
const chiefEngine = String.raw`#!/usr/bin/env node
const { createInterface } = require('node:readline')
let counter = 0
const send = (value) => console.log(JSON.stringify(value))
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { codexHome: process.env.CODEX_HOME } })
  if (method === 'thread/start') {
    send({ id, result: { ...params, thread: { id: 'desk', ephemeral: params.ephemeral },
      sandbox: { type: params.sandbox === 'read-only' ? 'readOnly' : 'unknown', networkAccess: false } } })
  }
  if (method === 'turn/start') {
    const { data } = JSON.parse(params.input[0].text)
    const { user } = JSON.parse(data)
    const turnId = String(++counter)
    const answer = user === 'Violet check?' ? { answer: 'Violet is waiting.' } :
      { answer: 'Draft', to: [1], message: 'No permission.' }
    send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
    send({ method: 'item/completed', params: { threadId: 'desk', turnId,
      item: { type:'agentMessage', text: JSON.stringify(answer) } } })
    send({ method: 'turn/completed', params: { threadId: 'desk', turn: { id: turnId, status: 'completed' } } })
  }
})
`

it('one Chief across two owned machines, even with no USB Pro, rejects a stale grant and cannot send from text', async () => {
  const fleet = await startFleet({ mutual: true, envA: { CABLE_DISABLE: 'false' } })
  let local: LocalClient | undefined, remote: LocalClient | undefined
  try {
    const { a, b } = fleet
    const folder = join(a.daemon.env.HOME!, '.config', 'harness')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const first = local = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    const request = (client: LocalClient, chief: Record<string, unknown>) =>
      client.request('harness_device_settings', { id: 'chief', patch: { chief } })
    expect(await request(first, { op: 'get' })).toMatchObject({ error: 'CHIEF_UNAVAILABLE' })
    writeFileSync(join(folder, 'pro-relay.key'), JSON.stringify({
      mac: 'e2:e0:00:00:00:03', key: 'Lamp_' + 'z'.repeat(32),
    }), { mode: 0o600 })
    writeFileSync(join(a.daemon.binDir, 'codex'), chiefEngine, { mode: 0o755 })
    expect(await request(first, { op: 'get' })).toMatchObject({ chief: { revision: 0, modes: { replies: 'ask' } } })
    const other = remote = await LocalClient.connect(b.daemon, { machineId: a.machineId })
    // The first remote call can wake a devices process with no live machine list yet.
    const watch = '8ae068dc-d4db-4973-8337-15a57b3044c1'
    const subscription = await request(other, { op:'observe', watch })
    expect(subscription, a.daemon.log().match(/chief remote refused · \w+/)?.[0]).toMatchObject({ok:true,events:[]})
    const change = { op: 'mode', category: 'followups', mode: 'recommend', revision: 0 }
    expect(await request(other, change)).toMatchObject({ ok: true, chief: { revision: 1 } })
    expect(await request(first, { ...change, mode: 'act' })).toEqual({ error: 'CHIEF_CHANGED', requestId: expect.any(String) })
    expect(await request(first, { op: 'get' })).toMatchObject({ chief: { modes: { followups: 'recommend' } } })
    expect(await request(other, { op:'ask', text:'Violet check?' })).toMatchObject({ ok:true, answer:'Violet is waiting.' })
    expect(await request(first, { op:'ask', text:'Send a message' })).toMatchObject({ answer:'Use the Pro to review and send.' })
    expect(JSON.stringify(await first.request('harness_devices_list'))).not.toMatch(/Violet|followups|preferences/)
    expect(a.daemon.log() + b.daemon.log()).not.toMatch(/Violet check|No permission\./)
  } finally {
    remote?.close()
    local?.close()
    await fleet.close()
  }
})
