import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from '../../config/env.js'
import { StateFileUnreadable, atomicWriteFile } from '../secureState.js'
import { MachinePeerStore, machinePeerFiles } from './machinePeers.js'

const FILE = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers.json')
const GONE_FILE = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers-gone.json')

// Pass-through until a test fills the disk: a write then stops part way, as ENOSPC leaves it. `failedReads`: the next
// reads of the gone list that fail (EIO), as a scanner or a full descriptor table fails them.
const disk = vi.hoisted(() => ({ full: false, failedReads: 0 }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (disk.failedReads > 0 && String(args[0]).endsWith('machinePeers-gone.json')) {
        disk.failedReads--
        throw Object.assign(new Error('EIO: fixture'), { code: 'EIO' })
      }
      return actual.readFileSync(...args)
    }) as typeof actual.readFileSync,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (!disk.full) return actual.writeFileSync(...args)
      actual.writeFileSync(args[0], String(args[1]).slice(0, 8))
      throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
    },
  }
})

beforeEach(() => { rmSync(FILE, { force: true }); rmSync(GONE_FILE, { force: true }) })
afterEach(() => { disk.full = false; disk.failedReads = 0; vi.restoreAllMocks() })

/** A machine the backend said was deleted (remoteRelay.ts): unpinned and remembered, so the trust group does not pin it
 *  again (groupSyncer.ts), until the account's machine list shows it again. */
describe('a machine marked gone', () => {
  const a = 'a'.repeat(32)
  const b = 'b'.repeat(32)
  beforeEach(() => { const peers = new MachinePeerStore(); peers.restore(peers.gone()); for (const p of peers.list()) peers.unlink(p.machineId) })

  it('loses its pin, and the mark outlives the store that made it', () => {
    const peers = new MachinePeerStore()
    peers.pin(a, 'pub-a', 'A'); peers.pin(b, 'pub-b', 'B')
    peers.markGone(a)
    expect(peers.get(a)).toBeNull()
    expect(peers.get(b)?.pub).toBe('pub-b')
    expect([...new MachinePeerStore().gone()]).toEqual([a])
  })

  it('is cleared once the machine list shows it again, and only then', () => {
    const peers = new MachinePeerStore()
    peers.markGone(a)
    expect(peers.restore([b])).toBe(false)
    expect(peers.gone().has(a)).toBe(true)
    expect(peers.restore([b, a])).toBe(true)
    expect(peers.gone().has(a)).toBe(false)
  })

  // 300 marks are seeded in one write, as writeGone writes them: 300 markGone calls were 300 trust writes, about 600
  // fsyncs, which passed 30 s under the gate's disk load (#5505). The one real mark then does the trimming.
  it('keeps only the most recent 256', () => {
    const id = (i: number) => i.toString(16).padStart(32, '0')
    const seeded = Array.from({ length: 300 }, (_, i) => id(i))
    mkdirSync(dirname(GONE_FILE), { recursive: true, mode: 0o700 })
    atomicWriteFile(GONE_FILE, JSON.stringify(seeded), 'trust')
    new MachinePeerStore().markGone(id(300))
    const kept = [...seeded.slice(-255), id(300)]
    expect(JSON.parse(readFileSync(GONE_FILE, 'utf8'))).toEqual(kept)
    expect([...new MachinePeerStore().gone()]).toEqual(kept)
  })

  // Review of #2101 (Batch S): restore() runs in the machine-list callback, and a mark file it cannot rewrite (a full or
  // read-only disk) threw out of it. The machine is back for this process all the same, and the log says so.
  it('is back even when the file cannot be rewritten, without throwing', () => {
    const peers = new MachinePeerStore()
    peers.markGone(a)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    disk.full = true
    expect(peers.restore([a])).toBe(true)
    expect(peers.gone().has(a)).toBe(false)
    expect(new MachinePeerStore().gone().has(a)).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not record'))
    // Marked gone again later, it is gone again.
    disk.full = false
    peers.markGone(a)
    expect(peers.gone().has(a)).toBe(true)
  })
})

/** A file an older build was writing in place, or a disk that filled: read as nothing pinned, and never written over,
 *  which would leave one pin where there were many. Made whole again, it is used again. */
describe('a pin file that cannot be read', () => {
  const a = 'a'.repeat(32)
  const b = 'b'.repeat(32)
  const c = 'c'.repeat(32)
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('a torn machinePeers.json is never written over', () => {
    writeFileSync(FILE, '[{"machineId":"' + a)
    const peers = new MachinePeerStore()
    expect(peers.get(a)).toBeNull(); expect(peers.list()).toEqual([])
    expect(() => peers.pin(b, 'pub-b', 'B')).toThrow(StateFileUnreadable)
    expect(() => peers.unlink(a)).toThrow(StateFileUnreadable)
    expect(readFileSync(FILE, 'utf8')).toBe('[{"machineId":"' + a)
  })

  it('an object where the list should be is unreadable too', () => {
    writeFileSync(FILE, '{}')
    const peers = new MachinePeerStore()
    expect(peers.get(a)).toBeNull(); expect(peers.list()).toEqual([])
    expect(() => peers.pin(b, 'pub-b', 'B')).toThrow(StateFileUnreadable)
    expect(() => peers.unlink(a)).toThrow(StateFileUnreadable)
    expect(readFileSync(FILE, 'utf8')).toBe('{}')
  })

  it('a pin that fails part way leaves the old pins', () => {
    const peers = new MachinePeerStore()
    peers.pin(a, 'pub-a', 'A'); peers.pin(b, 'pub-b', 'B')
    disk.full = true
    expect(() => peers.pin(c, 'pub-c', 'C')).toThrow(/ENOSPC/)
    disk.full = false
    expect(new MachinePeerStore().list().map(p => p.machineId).sort()).toEqual([a, b])
  })

  it('a torn gone list keeps its marks in memory and is not rewritten', () => {
    writeFileSync(GONE_FILE, '["' + b)
    const peers = new MachinePeerStore()
    expect(() => peers.markGone(a)).toThrow(StateFileUnreadable)
    expect(peers.gone().has(a)).toBe(true)
    expect(readFileSync(GONE_FILE, 'utf8')).toBe('["' + b)
    expect(peers.restore([a])).toBe(true)
    expect(peers.gone().has(a)).toBe(false)
    expect(readFileSync(GONE_FILE, 'utf8')).toBe('["' + b)
  })

  // A read that failed read nothing: the marks it holds must not be written over by those in memory alone.
  it('a gone list a read failed on is not written over by a mark or a return', async () => {
    const { READ_TRIES } = await import('../secureState.js')
    const peers = new MachinePeerStore()
    peers.markGone(b)
    peers.markGone(c)
    disk.failedReads = READ_TRIES
    expect(() => peers.markGone(a)).toThrow(StateFileUnreadable)
    expect(JSON.parse(readFileSync(GONE_FILE, 'utf8'))).toEqual([b, c])
    expect(peers.gone().has(a)).toBe(true)
    // Back in memory: the mark only this process held goes, and the file keeps the others.
    disk.failedReads = READ_TRIES
    expect(peers.restore([a])).toBe(true)
    expect(peers.gone().has(a)).toBe(false)
    expect(JSON.parse(readFileSync(GONE_FILE, 'utf8'))).toEqual([b, c])
  })

  it('a file made whole again is used', () => {
    writeFileSync(FILE, '[{"machineId":"' + a)
    const peers = new MachinePeerStore()
    expect(() => peers.pin(b, 'pub-b', 'B')).toThrow(StateFileUnreadable)
    writeFileSync(FILE, JSON.stringify([{ machineId: a, pub: 'pub-a', label: 'A', linkedAt: 1 }]))
    peers.pin(b, 'pub-b', 'B', 2)
    expect(peers.list().map(p => p.machineId)).toEqual([b, a])
  })

  it('names its files, each read as a list, for whoever reports the unreadable ones', () => {
    expect(machinePeerFiles().map(f => f.file)).toEqual([FILE, GONE_FILE, join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers-former.json')])
    for (const { parse } of machinePeerFiles()) {
      expect(parse('["x"]')).toEqual(['x'])
      expect(() => parse('{}')).toThrow()
    }
  })
})

/** The key a computer had when its pin went (machineKeys.ts). */
describe('a computer whose pin went', () => {
  const FORMER_FILE = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers-former.json')
  const id = (n: number): string => n.toString(16).padStart(32, '0')
  beforeEach(() => { rmSync(FORMER_FILE, { force: true }) })
  afterEach(() => { rmSync(FORMER_FILE, { force: true }) })

  it('is known by the key it had, over a restart: another one is not adopted, a link is taken', () => {
    new MachinePeerStore().pin(id(1), 'first', 'box')
    expect(new MachinePeerStore().adopt(id(1), 'next', 'box')).toBe(false)
    new MachinePeerStore().unlink(id(1))
    const peers = new MachinePeerStore()
    expect(peers.keys().keyOf(id(1))).toBe('first')
    expect(peers.adopt(id(1), 'next', 'box', 1, true)).toBe(false)
    expect(peers.get(id(1))).toBeNull()
    expect(peers.adopt(id(1), 'first', 'box')).toBe(true)
    peers.pin(id(1), 'next', 'box')
    expect(peers.get(id(1))?.pub).toBe('next')
  })

  it('is the person’s when they linked it, and no other device’s word makes it so', () => {
    const peers = new MachinePeerStore()
    const byPerson = () => [...peers.keys().byPerson].sort()
    peers.pin(id(1), 'linked', 'box')
    peers.pin(id(2), 'shared', 'box', 1, true)
    peers.adopt(id(3), 'brought', 'box')
    expect(byPerson()).toEqual(['linked'])
    peers.adopt(id(1), 'linked', 'box')
    expect(byPerson()).toEqual(['linked'])
    peers.pin(id(3), 'brought', 'box')
    expect(byPerson()).toEqual(['brought', 'linked'])
    peers.letGo(id(1), { pub: 'linked', letGo: true })
    peers.adopt(id(1), 'next', 'box', 1, true)
    expect(byPerson()).toEqual(['brought'])
  })

  it('back by another device’s word, has the time of the person’s link still', () => {
    new MachinePeerStore().pin(id(1), 'linked', 'box', 500)
    new MachinePeerStore().unlink(id(1))
    expect(new MachinePeerStore().adopt(id(1), 'linked', 'box', 9_000)).toBe(true)
    expect(new MachinePeerStore().get(id(1))).toMatchObject({ linkedAt: 500, byPerson: true })
  })

  it('let go, takes the next key by the log’s word alone', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'first', 'box')
    expect(peers.letGo(id(1), { pub: 'first', letGo: true })).toBe(true)
    expect(peers.adopt(id(1), 'next', 'box', 1)).toBe(false)
    expect(peers.adopt(id(1), 'next', 'box', 1, true)).toBe(true)
  })

  it('keeps the last 256, the ones let go going first', () => {
    const peers = new MachinePeerStore()
    atomicWriteFile(FORMER_FILE, JSON.stringify([{ machineId: id(0), pub: 'held', letGo: false },
      ...Array.from({ length: 255 }, (_, n) => ({ machineId: id(n + 1), pub: `k${n + 1}`, letGo: true }))]), 'trust')
    peers.letGo(id(256), { pub: 'k256', letGo: true })
    const { former } = peers.keys()
    expect(former.size).toBe(256)
    expect(former.get(id(0))).toEqual({ pub: 'held', letGo: false })
    expect(former.has(id(1))).toBe(false)
    expect(former.has(id(256))).toBe(true)
  })

  it('is never forgotten for another while it is held to; with that many, only the person links an unknown computer', () => {
    const peers = new MachinePeerStore()
    const rows = (count: number, letGo: boolean) => Array.from({ length: count }, (_, n) => ({ machineId: id(n), pub: `k${n}`, letGo: letGo && n > 0 }))
    const write = (list: object[]) => atomicWriteFile(FORMER_FILE, JSON.stringify(list), 'trust')
    write(rows(256, true))
    expect(peers.adopt(id(999), 'new', 'box')).toBe(false) // it may be one that was forgotten
    expect(peers.adopt(id(999), 'new', 'box', 1, true)).toBe(true)
    peers.unlink(id(999))
    const { former } = peers.keys()
    expect([former.size, former.get(id(0))?.pub, former.has(id(1)), former.get(id(999))?.pub]).toEqual([256, 'k0', false, 'new'])

    write(rows(256, false))
    expect(peers.adopt(id(999), 'new', 'box', 1, true)).toBe(false)
    peers.pin(id(999), 'new', 'box')
    peers.unlink(id(999))
    expect(peers.keys().former.size).toBe(257)
    expect(peers.adopt(id(0), 'other', 'box', 1, true)).toBe(false)
    expect(peers.adopt(id(0), 'k0', 'box')).toBe(true)
  })

  it.each([['refused', (peers: InstanceType<typeof MachinePeerStore>) => { peers.unlink(id(1)) }],
    ['deleted and listed again', (peers: InstanceType<typeof MachinePeerStore>) => { peers.markGone(id(1)); peers.restore([id(1)]) }],
  ])('the person linked, %s, is theirs still once it is back', (_name, went) => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'linked', 'box')
    went(peers)
    peers.adopt(id(1), 'linked', 'box')
    expect(peers.get(id(1))?.byPerson).toBe(true)
  })

  it('let go, is not taken back with that key on another device’s word', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'first', 'box')
    peers.letGo(id(1), { pub: 'first', letGo: true })
    expect(peers.adopt(id(1), 'first', 'box')).toBe(false)
    expect(peers.adopt(id(1), 'first', 'box', 1, true)).toBe(true)
  })

  it('let go and set up again while it is marked gone, is known by the new key, pinned once it is listed', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'first', 'box')
    peers.letGo(id(1), { pub: 'first', letGo: true })
    peers.markGone(id(1))
    expect(peers.adopt(id(1), 'second', 'box', 1, true)).toBe(true)
    expect(peers.get(id(1))).toBeNull()
    peers.restore([id(1)])
    expect(peers.adopt(id(1), 'third', 'box', 1, true)).toBe(false)
    expect(peers.adopt(id(1), 'second', 'box')).toBe(true)
    expect(peers.get(id(1))?.pub).toBe('second')
  })

  it('taken out, is the person’s no more when another device brings it back', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'linked', 'box')
    peers.letGo(id(1), { pub: 'linked', letGo: false })
    peers.adopt(id(1), 'linked', 'box')
    expect(peers.get(id(1))).toMatchObject({ pub: 'linked' })
    expect(peers.get(id(1))).not.toHaveProperty('byPerson')
  })

  it('taken out after its pin went, is the person’s no more either', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'linked', 'box', 500)
    peers.unlink(id(1))
    peers.takenOut('other')
    expect(peers.keys().former.get(id(1))).toEqual({ pub: 'linked', letGo: false, byPerson: true, linkedAt: 500 })
    peers.takenOut('linked')
    expect(peers.keys().former.get(id(1))).toEqual({ pub: 'linked', letGo: false })
  })

  it('linked with another key, still knows the one before as its own', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'first', 'box')
    peers.pin(id(1), 'second', 'box')
    expect(peers.keys().former.get(id(1))).toEqual({ pub: 'first', letGo: false })
    expect(peers.adopt(id(1), 'first', 'box')).toBe(false)
    // One another device brought was not the person's to hold to.
    peers.adopt(id(2), 'brought', 'box')
    peers.pin(id(2), 'linked', 'box')
    expect(peers.keys().former.has(id(2))).toBe(false)
    // One that cannot be kept does not stop the link.
    writeFileSync(FORMER_FILE, '[{')
    peers.pin(id(1), 'third', 'box')
    expect(peers.get(id(1))?.pub).toBe('third')
  })

  it('goes though the key it had cannot be kept', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'first', 'box')
    writeFileSync(FORMER_FILE, '[{"machineId"')
    expect(() => peers.unlink(id(1))).toThrow(StateFileUnreadable)
    expect(peers.get(id(1))).toBeNull()
  })

  it('leaves another account’s machine as it was: unlinked, nothing is kept of it', () => {
    const peers = new MachinePeerStore()
    peers.pin(id(1), 'kims', 'box', 1, true)
    peers.unlink(id(1))
    expect(peers.keys().keyOf(id(1))).toBeUndefined()
  })

  it('adopts nothing while the file cannot be read, and does not write it over', () => {
    writeFileSync(FORMER_FILE, '[{"machineId"')
    expect(() => new MachinePeerStore().adopt(id(1), 'next', 'box')).toThrow(StateFileUnreadable)
    expect(readFileSync(FORMER_FILE, 'utf8')).toBe('[{"machineId"')
    expect(new MachinePeerStore().get(id(1))).toBeNull()
  })
})
