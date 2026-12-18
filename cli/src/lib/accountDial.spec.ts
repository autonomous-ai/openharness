// Who the account's other machines are, for a notice that may ring a dial on one of them (#5597).
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

import type { ListedMachine } from '../device/machineList.js'
import { ACCOUNT_MACHINES_MAX, accountDialHosts, linkedIn, linkedMachines, notLinkedLine, readAccountDials } from './accountDial.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'

const PUB = Buffer.alloc(32, 7).toString('base64')

function machine(machineId: string, over: Partial<ListedMachine> = {}): ListedMachine {
  return { machineId, name: `name-${machineId}`, state: 'ready', authMode: 'remote', local: false, ...over }
}

const named = (rows: Array<{ machineId: string; name: string }>): string[] => rows.map((m) => m.machineId)

beforeEach(() => {
  const peers = new MachinePeerStore()
  for (const p of peers.list()) peers.unlink(p.machineId)
})

describe('the account\'s machines', () => {
  it('names the other linked machines, and those with a dial, sixteen at most', () => {
    const peers = new MachinePeerStore()
    const rows = Array.from({ length: 20 }, (_, i) => machine(`m${i}`, i % 2 === 0 ? { dial: true } : {}))
    for (const m of rows) peers.pin(m.machineId, PUB, m.name)
    const linked = linkedIn(peers)

    expect(ACCOUNT_MACHINES_MAX).toBe(16)
    expect(linkedMachines(rows, linked)).toEqual(rows.slice(0, 16).map((m) => ({ machineId: m.machineId, name: m.name })))
    expect(named(accountDialHosts(rows, linked))).toEqual(['m0', 'm2', 'm4', 'm6', 'm8', 'm10', 'm12', 'm14', 'm16', 'm18'])
    expect(accountDialHosts(rows.slice(0, 1), linked)).toEqual([{ machineId: 'm0', name: 'name-m0' }])
  })

  it('never names this computer', () => {
    const rows = [machine('here', { local: true, dial: true }), machine('there', { dial: true })]
    expect(named(linkedMachines(rows, () => true))).toEqual(['there'])
    expect(named(accountDialHosts(rows, () => true))).toEqual(['there'])
  })

  it('never names an unpinned, shared or gone machine', () => {
    const peers = new MachinePeerStore()
    peers.pin('pinned', PUB, 'pinned')
    peers.pin('shared', PUB, 'shared', Date.now(), true)
    peers.pin('gone', PUB, 'gone')
    peers.markGone('gone')
    const rows = ['pinned', 'unpinned', 'shared', 'gone'].map((id) => machine(id, { dial: true }))

    expect(named(linkedMachines(rows, linkedIn(peers)))).toEqual(['pinned'])
    expect(named(accountDialHosts(rows, linkedIn(peers)))).toEqual(['pinned'])
  })

  it('reads machines.json only as a regular file of 1 MiB at most', () => {
    const write = (text: string): string => {
      const dir = mkdtempSync(join(tmpdir(), 'account-dial-'))
      writeFileSync(join(dir, 'machines.json'), text)
      return dir
    }
    const list = JSON.stringify({ machines: [machine('here', { local: true, dial: true }), machine('a', { dial: true }), machine('b'), { machineId: 7, dial: true }] })
    const good = write(list)
    expect(readAccountDials(good, () => true).hosts).toEqual([{ machineId: 'a', name: 'name-a' }])

    const linkedTo = mkdtempSync(join(tmpdir(), 'account-dial-'))
    symlinkSync(join(good, 'machines.json'), join(linkedTo, 'machines.json'))
    expect(readAccountDials(linkedTo, () => true).hosts).toEqual([])

    expect(readAccountDials(write(list.padEnd(1024 * 1024 + 1, ' ')), () => true).hosts).toEqual([])
    expect(readAccountDials(write(list.padEnd(1024 * 1024, ' ')), () => true).hosts).toEqual([{ machineId: 'a', name: 'name-a' }])
    expect(readAccountDials(write('{"machines":[{"machineId"'), () => true).hosts).toEqual([])
    expect(readAccountDials(write('[]'), () => true).hosts).toEqual([])
    expect(readAccountDials(mkdtempSync(join(tmpdir(), 'account-dial-')), () => true).hosts).toEqual([])
    const folder = mkdtempSync(join(tmpdir(), 'account-dial-'))
    mkdirSync(join(folder, 'machines.json'))
    expect(readAccountDials(folder, () => true).hosts).toEqual([])
  })

  it('reads the pins of this computer by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'account-dial-'))
    writeFileSync(join(dir, 'machines.json'), JSON.stringify({ machines: [machine('a', { dial: true }), machine('b', { dial: true })] }))
    new MachinePeerStore().pin('b', PUB, 'b')
    expect(readAccountDials(dir).hosts).toEqual([{ machineId: 'b', name: 'name-b' }])
  })

  it('names the dial hosts this computer holds no pin for, and says so only when no dial can be reached (#5597, the PO)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'account-dial-'))
    const write = (rows: ListedMachine[]) => writeFileSync(join(dir, 'machines.json'), JSON.stringify({ machines: rows }))
    const studio = machine('studio', { name: 'Mac Studio', dial: true })
    const air = machine('air', { name: 'MacBook Air', dial: true })
    const pinned = (id: string) => id === 'pro'
    write([machine('here', { local: true }), studio, machine('plain'), machine('pro', { name: 'MacBook Pro', dial: true })])
    expect(readAccountDials(dir, pinned)).toEqual({ hosts: [{ machineId: 'pro', name: 'MacBook Pro' }], unlinked: [{ machineId: 'studio', name: 'Mac Studio' }], here: false })
    // A dial it can reach: nothing to say.
    expect(notLinkedLine(readAccountDials(dir, pinned))).toBeNull()

    write([machine('here', { local: true }), studio, machine('plain')])
    expect(notLinkedLine(readAccountDials(dir, pinned))).toBe('no dial: Mac Studio is not linked to this computer; open it once from the Desktop')
    write([machine('here', { local: true }), studio, air])
    expect(notLinkedLine(readAccountDials(dir, pinned))).toBe('no dial: Mac Studio, MacBook Air are not linked to this computer; open them once from the Desktop')
    // A dial here, or no dial anywhere: the plain answer.
    write([machine('here', { local: true, dial: true }), studio])
    expect(readAccountDials(dir, pinned).here).toBe(true)
    expect(notLinkedLine(readAccountDials(dir, pinned))).toBeNull()
    write([machine('here', { local: true }), machine('plain')])
    expect(notLinkedLine(readAccountDials(dir, pinned))).toBeNull()
    // Sixteen named at most, as every list of the account's machines.
    write(Array.from({ length: 20 }, (_, i) => machine(`m${i}`, { dial: true })))
    expect(readAccountDials(dir, () => false).unlinked).toHaveLength(ACCOUNT_MACHINES_MAX)
    expect(readAccountDials(mkdtempSync(join(tmpdir(), 'account-dial-')), () => false)).toEqual({ hosts: [], unlinked: [], here: false })
  })
})
