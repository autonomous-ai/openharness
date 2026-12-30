/**
 * A device removed on one computer while the account's list still names it: two real daemons on one fake backend that
 * takes no removal (harness/fakeBackend.ts `deviceRemovals`). The person removes a phone on B while A is off, and links it
 * again on A: A has it back at once, and on B it is new, out until the person answers there. "It's mine" on B lets it back
 * with that one click; Remove on B takes it out on both, and off the list once the list takes it.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { b64e, newIdentity, type Identity } from '../src/lib/e2ee/core.js'
import { nextDevLogEntry, signDevLogEntry } from '../src/lib/e2ee/deviceLog.js'
import { connectWithPassword } from '../src/lib/e2ee/relayClient.js'
import { localDaemonFetch } from '../src/testing/localDaemon.js'
import { linkByCode } from './harness/codePairing.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, writeE2ee, type Fleet } from './harness/fleet.js'
import { RelayPhone } from './harness/relayPhone.js'

type Roster = { members: Array<{ pub: string }>; removed: Array<{ pub: string; at: number; again?: number }> }
type Pair = { identityPub: string }

let fleet: Fleet | null = null
afterEach(async () => { await fleet?.close(); fleet = null })

const file = async <T>(daemon: IsolatedDaemon, name: string): Promise<T> => JSON.parse(await readFile(join(daemon.dataDir, 'e2e', name), 'utf8')) as T
const call = async (daemon: IsolatedDaemon, path: string, body?: unknown): Promise<Record<string, unknown>> => {
  const res = await localDaemonFetch(daemon.dataDir, daemon.configuredPort)(`http://127.0.0.1:${daemon.port}/api/devices${path}`,
    body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  return await res.json() as Record<string, unknown>
}
/** How `daemon` has the key: trusted (it may connect), a member of the group, removed with nothing that put it back since,
 *  and new on the page. */
async function has(daemon: IsolatedDaemon, pub: string): Promise<{ trusted: boolean; member: boolean; removed: boolean; isNew: boolean }> {
  const roster = await file<Roster>(daemon, 'group.json')
  const paired = await file<Pair[]>(daemon, 'paired.json')
  const pending = (await call(daemon, '')).pending as string[] | undefined
  const member = roster.members.some((m) => m.pub === pub)
  return { trusted: paired.some((p) => p.identityPub === pub), member, removed: !member && roster.removed.some((t) => t.pub === pub), isNew: !!pending?.includes(pub) }
}
const KNOWN = { trusted: true, member: true, removed: false, isNew: false }
const OUT_AND_NEW = { trusted: false, member: false, removed: true, isNew: true }
const comes = async (what: string, daemon: IsolatedDaemon, pub: string, wanted: object): Promise<void> => {
  let last: unknown
  try { await until(what, async () => { last = await has(daemon, pub); return JSON.stringify(last) === JSON.stringify(wanted) }, 45_000, 250) }
  catch (error) { throw new Error(`${(error as Error).message}: ${JSON.stringify(last)}`) }
}

/** Two linked computers on the account's log, and `count` phones the person said are theirs on both. */
async function withPhones(count: number): Promise<Fleet & { phones: Array<{ id: Identity; pub: string }> }> {
  const f = fleet = await startFleet({ mutual: true })
  f.backend.enableDeviceLog()
  for (const m of [f.a, f.b]) await m.daemon.restart()
  const [a, b] = [b64e(f.a.identity.pub), b64e(f.b.identity.pub)]
  await until('both on the account\'s log', () => !!f.backend.deviceLog!.state.active[a] && !!f.backend.deviceLog!.state.active[b], 60_000)
  const phones = Array.from({ length: count }, () => { const id = newIdentity(); return { id, pub: b64e(id.pub) } })
  for (const { id, pub } of phones) {
    const entry = signDevLogEntry(nextDevLogEntry(f.backend.deviceLog!.state, { op: 'add', pub, kind: 'viewer', machineId: '', label: 'phone', signer: pub }, Date.now()), id.priv)
    expect(f.backend.appendDeviceEntry(entry)).toHaveProperty('head')
  }
  // New on both first: "It's mine" on one is soon the other's too.
  const isNew = async (m: { daemon: IsolatedDaemon }) => { const pending = (await call(m.daemon, '')).pending as string[] | undefined; return phones.every((p) => pending?.includes(p.pub)) }
  await until('the phones on both pages', async () => await isNew(f.a) && await isNew(f.b), 45_000)
  for (const m of [f.a, f.b]) for (const { pub } of phones) await call(m.daemon, '/dismiss', { pub, confirm: true })
  for (const m of [f.a, f.b]) for (const { pub } of phones) await comes('the phone known', m.daemon, pub, KNOWN)
  return { ...f, phones }
}

/** Two linked computers and a phone known on both, which the person removes on B while A is off, then links again on A: by its
 *  password, or by a code, which says no kind. */
async function linkedAgainOnA(byCode = false): Promise<Fleet & { phone: string }> {
  const f = await withPhones(1)
  const phone = f.phones[0].pub
  await f.a.daemon.stop()
  f.backend.deviceRemovals = false
  await call(f.b.daemon, '/remove', { pub: phone })
  expect(f.backend.removalsRefused).toBeGreaterThan(0)
  expect(await has(f.b.daemon, phone)).toMatchObject({ trusted: false, member: false, removed: true })
  const others = (await file<Pair[]>(f.a.daemon, 'paired.json')).filter((p) => p.identityPub !== phone)
  await writeE2ee(f.a.daemon, { 'paired.json': [...others, { identityPub: phone, label: 'phone', pairedAt: Date.now(), linkedAt: Date.now(), role: 'web', ...(byCode ? {} : { byPerson: true, kind: 'viewer' }) }] })
  await f.a.daemon.start()
  await comes('the phone new on B, and out', f.b.daemon, phone, OUT_AND_NEW)
  await comes('the phone back on A', f.a.daemon, phone, KNOWN)
  return { ...f, phone }
}

it.each([['password', false], ['code', true]])('is new on the computer it was removed on when another says it was linked again by %s, and "It\'s mine" there lets it back', async (_, byCode) => {
  const { a, b, backend, phone } = await linkedAgainOnA(byCode)
  // The list is not asked for it meanwhile, also not by a daemon that starts again.
  const asked = backend.removalsRefused
  await b.daemon.restart()
  await comes('the phone still new on B', b.daemon, phone, OUT_AND_NEW)
  expect(backend.removalsRefused).toBe(asked)
  await call(b.daemon, '/dismiss', { pub: phone, confirm: true })
  await comes('the phone back on B', b.daemon, phone, KNOWN)
  // Both hold to it once they have spoken again.
  await a.daemon.restart()
  await comes('the phone known on A', a.daemon, phone, KNOWN)
  await b.daemon.restart()
  await comes('the phone known on B', b.daemon, phone, KNOWN)
  expect(backend.deviceLog!.state.active[phone]).toBeDefined()
})

it('Remove there again takes it out on both, and off the list as soon as the list takes it', async () => {
  const { a, b, backend, phone } = await linkedAgainOnA()
  const asked = backend.removalsRefused
  await call(b.daemon, '/remove', { pub: phone })
  expect(backend.removalsRefused).toBeGreaterThan(asked)
  await until('the phone out on A', async () => { const on = await has(a.daemon, phone); return !on.trusted && !on.member && on.removed }, 45_000, 250)
  expect(await has(b.daemon, phone)).toMatchObject({ trusted: false, member: false, removed: true })
  backend.deviceRemovals = true
  await b.daemon.restart()
  await until('the phone off the list', () => !backend.deviceLog!.state.active[phone], 45_000)
  for (const m of [a, b]) await until('no phone on its page', async () => !((await call(m.daemon, '')).members as Array<{ pub: string }>).some((x) => x.pub === phone), 45_000)
})

it.each([['code', 'on'], ['code', 'off'], ['password', 'off']])('a phone linked again by %s is not taken off the list by another computer, %s meanwhile, that is told of its older removal after', async (how, meanwhile) => {
  const { a: book, b: desk, backend, phones: [teller, phone] } = await withPhones(2)
  for (const token of ['teller', 'phone']) backend.addUser(token)
  // The list refuses the teller's own entry: nothing of its removal is there.
  const pressed = Date.now()
  if (meanwhile === 'off') await desk.daemon.stop()
  if (how === 'code') await linkByCode({ backend, machineId: book.machineId, daemon: book.daemon, identity: phone.id, token: 'phone', label: 'phone' })
  else {
    const res = await localDaemonFetch(book.daemon.dataDir, book.daemon.configuredPort)(`http://127.0.0.1:${book.daemon.port}/api/remote-password/set`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'a password of the test' }),
    })
    expect(res.status).toBe(200)
    expect(await connectWithPassword({ targetMachineId: book.machineId, password: 'a password of the test', selfIdentity: phone.id, accessToken: 'phone',
      backendWsBase: backend.wsUrl, autonomousEnv: 'prod', self: { kind: 'viewer', label: 'phone' } })).toMatchObject({ ok: true })
  }
  const entry = async (on: IsolatedDaemon) => (await file<{ members: Array<{ pub: string; at: number }> }>(on, 'group.json')).members.find((m) => m.pub === phone.pub)?.at ?? 0
  // Started again it is told of the removal first: before the link, which it hears of only from the other computer.
  if (meanwhile === 'off') {
    await desk.daemon.start()
    await until('the other computer on the relay', () => backend.nodeUp(desk.machineId), 30_000)
  }
  // Up to half a minute: a call that failed while the two were starting is not made again sooner.
  else await until('the other computer hears of the link', async () => await entry(desk.daemon) > pressed, 45_000)
  for (const on of [desk, book]) {
    const told = new RelayPhone({ backend, machineId: on.machineId, identity: teller.id, machinePub: on.identity.pub, token: 'teller' })
    await told.open()
    const self = { pub: teller.pub, kind: 'viewer', label: 'phone', at: 1 }
    expect(await told.request('group_sync', { self, members: [], removed: [{ pub: phone.pub, at: pressed }] }, 30_000, true)).not.toHaveProperty('error')
    told.close()
  }
  // Theirs to say on the one that was told, which keeps the time of the press; known where the person linked it.
  await comes('the phone new there, and out', desk.daemon, phone.pub, OUT_AND_NEW)
  expect((await file<Roster>(desk.daemon, 'group.json')).removed.find((t) => t.pub === phone.pub)).toMatchObject({ at: pressed, again: await entry(book.daemon) })
  await comes('the phone known where it was linked', book.daemon, phone.pub, KNOWN)
  for (const m of [desk, book]) await m.daemon.restart()
  await comes('the phone still new there', desk.daemon, phone.pub, OUT_AND_NEW)
  await comes('the phone still known where it was linked', book.daemon, phone.pub, KNOWN)
  expect(backend.deviceLog!.state.active[phone.pub]).toBeDefined()
})
