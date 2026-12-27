import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { IsolatedDaemon } from './harness/daemon.js'
import { FakeDial } from './harness/fakeDial.js'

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
