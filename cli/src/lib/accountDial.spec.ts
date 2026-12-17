// Who the account's other machines are, for a notice that may ring a dial on one of them (#5597).
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

import type { ListedMachine } from '../device/machineList.js'
import { ACCOUNT_MACHINES_MAX, accountDialHosts, linkedIn, linkedMachines, readAccountDialHosts } from './accountDial.js'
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
    expect(readAccountDialHosts(good, () => true)).toEqual([{ machineId: 'a', name: 'name-a' }])

    const linkedTo = mkdtempSync(join(tmpdir(), 'account-dial-'))
    symlinkSync(join(good, 'machines.json'), join(linkedTo, 'machines.json'))
    expect(readAccountDialHosts(linkedTo, () => true)).toEqual([])

    expect(readAccountDialHosts(write(list.padEnd(1024 * 1024 + 1, ' ')), () => true)).toEqual([])
    expect(readAccountDialHosts(write(list.padEnd(1024 * 1024, ' ')), () => true)).toEqual([{ machineId: 'a', name: 'name-a' }])
    expect(readAccountDialHosts(write('{"machines":[{"machineId"'), () => true)).toEqual([])
    expect(readAccountDialHosts(write('[]'), () => true)).toEqual([])
    expect(readAccountDialHosts(mkdtempSync(join(tmpdir(), 'account-dial-')), () => true)).toEqual([])
    const folder = mkdtempSync(join(tmpdir(), 'account-dial-'))
    mkdirSync(join(folder, 'machines.json'))
    expect(readAccountDialHosts(folder, () => true)).toEqual([])
  })

  it('reads the pins of this computer by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'account-dial-'))
    writeFileSync(join(dir, 'machines.json'), JSON.stringify({ machines: [machine('a', { dial: true }), machine('b', { dial: true })] }))
    new MachinePeerStore().pin('b', PUB, 'b')
    expect(readAccountDialHosts(dir)).toEqual([{ machineId: 'b', name: 'name-b' }])
  })
})
