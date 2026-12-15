import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { NODE_MIGRATION_FILE, failedNode, nodeMigration, nodePin, nodeTries, recordNodeMigration, recordNodePin, settleNodeMigration } from './nodeMigration.js'

// Pass-through, recording what reaches each file: opened, written, or renamed onto.
const disk = vi.hoisted(() => ({ events: [] as string[] }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.events.push(`open ${String(args[0])}`); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { disk.events.push(`write ${String(args[0])}`); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
  }
})

describe('the node migration record', () => {
  let dir = ''
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })
  const fresh = (): string => (dir = mkdtempSync(join(tmpdir(), 'node-migration-')))

  it('keeps the Node that failed through later reasons, until nothing holds the daemon back', () => {
    fresh()
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.22.2-darwin-arm64/bin/node')
    // A later update that could not reach the manifest must not forget which Node failed here.
    recordNodeMigration(dir, 'manifest-unreachable')
    expect(nodeMigration(dir)).toBe('manifest-unreachable')
    expect(failedNode(dir)).toBe('/h/runtime/node-v24.22.2-darwin-arm64/bin/node')
    recordNodeMigration(dir, null)
    // The rollback's count stays (#5431): it is what bounds the tries of that Node.
    expect({ reason: nodeMigration(dir), failed: failedNode(dir), tries: nodeTries(dir, '/h/runtime/node-v24.22.2-darwin-arm64/bin/node') })
      .toEqual({ reason: null, failed: null, tries: 1 })
  })

  it('removes the record when nothing is in it', () => {
    fresh()
    recordNodeMigration(dir, 'manifest-unreachable')
    recordNodeMigration(dir, null)
    expect(existsSync(join(dir, NODE_MIGRATION_FILE))).toBe(false)
  })

  it('is cleared by a core that runs on Node 24, and kept by one below it', () => {
    fresh()
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.22.2-darwin-arm64/bin/node')
    settleNodeMigration(dir, '22.23.2')
    expect(nodeMigration(dir)).toBe('rolled-back')
    settleNodeMigration(dir, '24.22.2')
    expect({ reason: nodeMigration(dir), failed: failedNode(dir) }).toEqual({ reason: null, failed: null })
  })

  it('keeps the pin the updater last saw through every outcome, success included', () => {
    fresh()
    expect(nodePin(dir)).toBeNull()
    recordNodePin(dir, '24.22.3')
    expect({ pin: nodePin(dir), reason: nodeMigration(dir) }).toEqual({ pin: '24.22.3', reason: null })
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.22.3-darwin-arm64/bin/node')
    expect({ pin: nodePin(dir), reason: nodeMigration(dir) }).toEqual({ pin: '24.22.3', reason: 'rolled-back' })
    // Seen again while the rollback stands: the reason and the Node that failed stay.
    recordNodePin(dir, '24.22.3')
    expect({ pin: nodePin(dir), reason: nodeMigration(dir), failed: failedNode(dir) })
      .toEqual({ pin: '24.22.3', reason: 'rolled-back', failed: '/h/runtime/node-v24.22.3-darwin-arm64/bin/node' })
    // Nothing holds the daemon back: the pin is still what the counts compare with.
    recordNodeMigration(dir, null)
    expect({ pin: nodePin(dir), reason: nodeMigration(dir), failed: failedNode(dir) }).toEqual({ pin: '24.22.3', reason: null, failed: null })
    expect(Object.keys(JSON.parse(readFileSync(join(dir, NODE_MIGRATION_FILE), 'utf8'))).sort()).toEqual(['at', 'pin', 'tried', 'tries'])
  })

  // A rollback from one Node 24 to another leaves the core on 24: cleared there, the Node that failed was tried again at
  // every update after.
  it('is kept by a core on a Node below the pin, and cleared, but for the pin, by one on it', () => {
    fresh()
    recordNodePin(dir, '24.22.3')
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.22.3-darwin-arm64/bin/node')
    settleNodeMigration(dir, '24.22.2')
    expect({ reason: nodeMigration(dir), failed: failedNode(dir) }).toEqual({ reason: 'rolled-back', failed: '/h/runtime/node-v24.22.3-darwin-arm64/bin/node' })
    settleNodeMigration(dir, '24.22.3')
    expect({ pin: nodePin(dir), reason: nodeMigration(dir), failed: failedNode(dir) }).toEqual({ pin: '24.22.3', reason: null, failed: null })
  })

  it('writes nothing at a core\'s start when nothing is held back', () => {
    fresh()
    settleNodeMigration(dir, '24.22.3')
    expect(existsSync(join(dir, NODE_MIGRATION_FILE))).toBe(false)
    recordNodePin(dir, '24.22.3')
    const before = readFileSync(join(dir, NODE_MIGRATION_FILE), 'utf8')
    disk.events = []
    settleNodeMigration(dir, '24.22.3')
    expect(readFileSync(join(dir, NODE_MIGRATION_FILE), 'utf8')).toBe(before)
    expect(disk.events.filter((event) => !event.startsWith('open '))).toEqual([])
  })

  it('reads a record from before the pin as it did: no pin, cleared on Node 24', () => {
    fresh()
    writeFileSync(join(dir, NODE_MIGRATION_FILE), JSON.stringify({ reason: 'rolled-back', at: 1, node: '/h/runtime/node-v24.22.2-darwin-arm64/bin/node' }))
    expect({ pin: nodePin(dir), reason: nodeMigration(dir) }).toEqual({ pin: null, reason: 'rolled-back' })
    settleNodeMigration(dir, '24.22.2')
    expect({ pin: nodePin(dir), reason: nodeMigration(dir), failed: failedNode(dir) }).toEqual({ pin: null, reason: null, failed: null })
  })

  it('the save goes through a temporary file renamed onto the target', () => {
    const file = join(fresh(), NODE_MIGRATION_FILE)
    disk.events = []
    recordNodeMigration(dir, 'rolled-back')
    expect(disk.events.filter((event) => event.endsWith(` ${file}`))).toEqual([`rename ${file}`])
  })

  it('a file at the old temporary name is left alone', () => {
    const planted = `${join(fresh(), NODE_MIGRATION_FILE)}.tmp`
    writeFileSync(planted, 'planted')
    recordNodeMigration(dir, 'rolled-back')
    expect(readFileSync(planted, 'utf8')).toBe('planted')
  })

  it('a torn node-migration.json is set aside, not written over', () => {
    const file = join(fresh(), NODE_MIGRATION_FILE)
    writeFileSync(file, '{"')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(nodeMigration(dir)).toBeNull()
    recordNodeMigration(dir, 'rolled-back')
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('{"')
    expect(nodeMigration(dir)).toBe('rolled-back')
    expect(warn).toHaveBeenCalledWith('[state] node-migration.json could not be read (not valid JSON); kept as node-migration.json.unreadable, starting empty.')
  })

  // Read as none, the next reason would forget the Node that failed here, and the updater would move to it again.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a record this account cannot read is not written over by a later reason', () => {
    const file = join(fresh(), NODE_MIGRATION_FILE)
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.22.2-darwin-arm64/bin/node')
    const before = readFileSync(file, 'utf8')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    chmodSync(file, 0o000)
    recordNodeMigration(dir, 'manifest-unreachable')
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(error).toHaveBeenCalledWith('[update] could not record why the daemon\'s Node stays as it is (StateFileUnreadable)')
  })

  // A rollback cannot tell the build from the Node: a Node gets two (#5431). The count outlives the core's start on it,
  // which clears the reason while the build is still on probation, so a third rollback cannot start the count over.
  it('counts the rollbacks of one Node, and keeps the count when a core on the pin settles the record', () => {
    fresh()
    const v3 = '/h/runtime/node-v24.22.3-darwin-arm64/bin/node'
    recordNodePin(dir, '24.22.3')
    expect(nodeTries(dir, v3)).toBe(0)
    recordNodeMigration(dir, 'rolled-back', v3)
    expect(nodeTries(dir, v3)).toBe(1)
    settleNodeMigration(dir, '24.22.3')
    expect({ reason: nodeMigration(dir), failed: failedNode(dir), tries: nodeTries(dir, v3) }).toEqual({ reason: null, failed: null, tries: 1 })
    recordNodeMigration(dir, 'rolled-back', v3)
    expect(nodeTries(dir, v3)).toBe(2)
    // Another Node starts its own count; one that only did not run is not a rollback.
    recordNodeMigration(dir, 'does-not-run', '/h/runtime/node-v24.23.0-darwin-arm64/bin/node')
    expect(nodeTries(dir, v3)).toBe(2)
    recordNodeMigration(dir, 'rolled-back', '/h/runtime/node-v24.23.0-darwin-arm64/bin/node')
    expect({ v3: nodeTries(dir, v3), next: nodeTries(dir, '/h/runtime/node-v24.23.0-darwin-arm64/bin/node') }).toEqual({ v3: 0, next: 1 })
  })

  it('reads a rollback recorded before the count as one try of its Node', () => {
    fresh()
    writeFileSync(join(dir, NODE_MIGRATION_FILE), JSON.stringify({ reason: 'rolled-back', at: 1, node: '/h/runtime/node-v24.22.3-darwin-arm64/bin/node' }))
    expect(nodeTries(dir, '/h/runtime/node-v24.22.3-darwin-arm64/bin/node')).toBe(1)
    // Kept when the record is written again: a core on that Node settles it while the second try is on probation.
    settleNodeMigration(dir, '24.22.3')
    expect(nodeTries(dir, '/h/runtime/node-v24.22.3-darwin-arm64/bin/node')).toBe(1)
  })

  // The updater holds a Node no rollback counts for (lib/selfUpdate.ts `nodeToMoveTo`): the reason recorded after it
  // (a manifest it could not read) must not make one the build did not run on look like a rollback's.
  it('leaves no count for a Node the build did not run on, whatever is recorded after it', () => {
    fresh()
    const v3 = '/h/runtime/node-v24.22.3-darwin-arm64/bin/node'
    recordNodeMigration(dir, 'rolled-back', v3)
    recordNodeMigration(dir, 'does-not-run', v3)
    recordNodeMigration(dir, 'manifest-unreachable')
    expect({ failed: failedNode(dir), tries: nodeTries(dir, v3) }).toEqual({ failed: v3, tries: 0 })
  })
})
