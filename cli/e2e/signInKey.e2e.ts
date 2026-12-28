/**
 * A computer signed in again under a new machine id, on real daemons and one fake backend that keeps the account's
 * device key log: it comes in under the id it has now, with a key of its own there, and the key it had is off the list.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { newSignInEpoch } from '../src/lib/authSession.js'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { nextDevLogEntry, signDevLogEntry } from '../src/lib/e2ee/deviceLog.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { signedInDaemon, signIn, writeE2ee } from './harness/fleet.js'

let backend: FakeBackend | null = null
const daemons: IsolatedDaemon[] = []
afterEach(async () => {
  await Promise.allSettled(daemons.splice(0).map((d) => d.close()))
  await backend?.close()
  backend = null
})

const midOf = (n: number): string => String(n).repeat(32)
const specOf = (name: string, n: number, computer = n): FakeMachine =>
  ({ machineId: midOf(n), computerId: `e2e-computer-0000-0000-00000000000${computer}`, name, token: `e2e-token-${name}-${n}` })

async function machine(b: FakeBackend, name: string, n: number): Promise<{ daemon: IsolatedDaemon; pub: string }> {
  const identity = newIdentity()
  const spec = specOf(name, n)
  b.addMachine(spec)
  const daemon = await signedInDaemon(b, spec)
  daemons.push(daemon)
  await signIn(daemon, spec, newSignInEpoch())
  await writeE2ee(daemon, { 'identity.json': { priv: b64e(identity.priv), pub: b64e(identity.pub) } })
  await daemon.start()
  await until(`${name} on the list`, () => !!b.deviceLog!.state.active[b64e(identity.pub)], 60_000)
  return { daemon, pub: b64e(identity.pub) }
}
/** The key the list has for machine `n`. */
const listed = (b: FakeBackend, n: number): string | undefined =>
  Object.values(b.deviceLog!.state.active).find((m) => m.machineId === midOf(n))?.pub
/** The key `d` has pinned for machine `n`. */
const pinned = (d: IsolatedDaemon, n: number): string | undefined => {
  const file = join(d.dataDir, 'e2e', 'machinePeers.json')
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Array<{ machineId: string; pub: string }>).find((p) => p.machineId === midOf(n))?.pub : undefined
}
const gone = (pid: number): boolean => { try { process.kill(pid, 0); return false } catch { return true } }
const session = (d: IsolatedDaemon): Record<string, unknown> => JSON.parse(readFileSync(join(d.root, 'auth', 'session.json'), 'utf8')) as Record<string, unknown>

describe('a computer signed in again under a new machine id', () => {
  it('comes in under it with a new key, and takes the one it had off the list', async () => {
    const b = backend = await FakeBackend.start()
    b.enableDeviceLog()
    const a = await machine(b, 'machine-a', 1)
    const m = await machine(b, 'machine-b', 2)
    await until('A to know B', () => pinned(a.daemon, 2) === m.pub, 60_000)

    // Its record alone goes, its key left on the list.
    const pid = m.daemon.pid!
    b.injectDown(midOf(2), '', { type: 'machine_revoked' })
    await until('B to stop', () => gone(pid), 30_000)
    const again = specOf('machine-b', 4, 2)
    b.addMachine(again)
    await signIn(m.daemon, again, newSignInEpoch())
    await m.daemon.start()

    await until('B under its new id', () => !!listed(b, 4), 60_000)
    await until('its earlier key off the list', () => !listed(b, 2), 60_000)
    const key = listed(b, 4)!
    expect(key).not.toBe(m.pub)
    await until('A to have it there', () => pinned(a.daemon, 4) === key, 60_000)

    // The id it had stays closed to a key that comes under it later.
    const later = newIdentity()
    const add = nextDevLogEntry(b.deviceLog!.state, { op: 'add', pub: b64e(later.pub), kind: 'machine', machineId: midOf(2), label: 'machine-b', signer: b64e(later.pub) }, Date.now())
    expect(b.appendDeviceEntry(signDevLogEntry(add, later.priv))).toHaveProperty('head')
    const devices = async (): Promise<Array<{ pub: string }>> => ((await (await fetch(`http://127.0.0.1:${a.daemon.port}/api/devices`, { headers: a.daemon.localHeaders({ 'x-adapter-local': '1' }) })).json()) as { members: Array<{ pub: string }> }).members
    await until('A to read it', async () => (await devices()).some((d) => d.pub === b64e(later.pub)), 30_000)
    expect(pinned(a.daemon, 2)).not.toBe(b64e(later.pub))
  }, 240_000)

  it('removed while it was off, it comes back with one sign-in', async () => {
    const b = backend = await FakeBackend.start()
    b.enableDeviceLog()
    const a = await machine(b, 'machine-a', 1)
    const m = await machine(b, 'machine-b', 2)
    await until('A to know B', () => pinned(a.daemon, 2) === m.pub, 60_000)
    await m.daemon.stop()
    const removed = await fetch(`http://127.0.0.1:${a.daemon.port}/api/devices/remove`, {
      method: 'POST', headers: a.daemon.localHeaders({ 'x-adapter-local': '1', 'content-type': 'application/json' }), body: JSON.stringify({ pub: m.pub }),
    })
    expect(removed.status).toBe(200)

    const again = specOf('machine-b', 4, 2)
    b.addMachine(again)
    const epoch = `${randomUUID()}@${Date.now()}`
    await signIn(m.daemon, again, epoch)
    await m.daemon.start()
    await until('B under its new id', () => !!listed(b, 4), 60_000)
    expect(listed(b, 4)).not.toBe(m.pub)
    expect(session(m.daemon)).toMatchObject({ signInEpoch: epoch, machineId: midOf(4) })
    expect(session(m.daemon).signedOut).toBeUndefined()
  }, 240_000)
})
