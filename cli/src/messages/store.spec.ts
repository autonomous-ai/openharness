import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keysMessage } from './keys.js'
import { LIMITS, type Message } from './model.js'
import { MessageStore } from './store.js'

// Pass-through, noting each open, write and rename by path, until a test fills the disk: a write then stops part way,
// as ENOSPC leaves it.
const disk = vi.hoisted(() => ({ full: false, touched: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.touched.push(`open ${String(args[0])}`); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      disk.touched.push(`write ${String(args[0])}`)
      if (!disk.full) return actual.writeFileSync(...args)
      actual.writeFileSync(args[0], String(args[1]).slice(0, 8))
      throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.touched.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
  }
})

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'store-')) })
afterEach(() => { disk.full = false; disk.touched = []; rmSync(dir, { recursive: true, force: true }) })

const message = (n: number, tabId = 'app'): Message => ({
  id: `m${String(n).padStart(7, '0')}`, tabId, text: `t${n}`, at: n,
  from: { machineId: 'm1', agentId: 'a', name: 'a', engine: 'claude', machine: 'studio' },
  to: [{ machineId: 'm1', agentId: 'b', name: 'b' }],
})

describe('Agent Messages\' saved state', () => {
  it('starts empty, saves privately, and reads back only what parses', () => {
    const store = new MessageStore(join(dir, 'state'))
    expect(store.state).toEqual({ history: [], local: [], outbox: [], noted: {}, notes: {} })
    store.record(message(1))
    store.state.local.push({ key: 'k', messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 0 })
    store.state.outbox.push({ messageId: 'm0000001', machineId: 'm2', nextTryAt: 0, tries: 0 })
    // Another account's machine, through the shared tab it was routed to: the route is kept with it.
    store.state.outbox.push({ messageId: 'm0000001', machineId: 'bob-mini', nextTryAt: 0, tries: 0, sharedTabId: 'a'.repeat(24) })
    store.state.noted.b = 'sig'
    store.state.notes.b = { pane: '%1', key: '0note-sig', signature: 'sig' }
    store.save()
    const again = new MessageStore(join(dir, 'state'))
    expect(again.state.history.map((e) => e.message.id)).toEqual(['m0000001'])
    expect(again.state.local).toHaveLength(1)
    expect(again.state.outbox).toEqual([{ messageId: 'm0000001', machineId: 'm2', nextTryAt: 0, tries: 0 },
      { messageId: 'm0000001', machineId: 'bob-mini', nextTryAt: 0, tries: 0, sharedTabId: 'a'.repeat(24) }])
    expect(again.state.noted).toEqual({ b: 'sig' })
    // A bare `%1`, as every state written before other backends holds it, is read as the tmux pane it was.
    expect(again.state.local[0].pane).toBe('tmux\u0000%1')
    expect(again.state.notes).toEqual({ b: { pane: 'tmux\u0000%1', key: '0note-sig', signature: 'sig' } })
    writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({ history: [{ message: { id: 'bad' } }, { message: message(2) }], local: [null, { key: 1 }], outbox: [null, { messageId: 'm0000002', machineId: 'm2', sharedTabId: 7 }], noted: 'x', notes: [] }))
    const partial = new MessageStore(join(dir, 'state'))
    expect(partial.state).toEqual({ history: [{ message: message(2), statuses: [] }], local: [], outbox: [], noted: {}, notes: {} })
  })

  it('the save goes through a temporary file renamed onto the target', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.save()
    disk.touched = []
    store.record(message(1))
    store.save()
    expect(disk.touched.filter((t) => t.endsWith(` ${store.file}`))).toEqual([`rename ${store.file}`])
  })

  it('a file at the old temporary name is left alone', () => {
    mkdirSync(join(dir, 'state'))
    const planted = join(dir, 'state', `state.json.${process.pid}.tmp`)
    writeFileSync(planted, 'planted')
    new MessageStore(join(dir, 'state')).save()
    expect(readFileSync(planted, 'utf8')).toBe('planted')
  })

  it('a save that fails part way leaves the old file, and no temporary file', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.save()
    store.record(message(2))
    disk.full = true
    expect(() => store.save()).toThrow(/ENOSPC/)
    disk.full = false
    expect(new MessageStore(join(dir, 'state')).state.history.map((e) => e.message.id)).toEqual(['m0000001'])
    expect(readdirSync(join(dir, 'state'))).toEqual(['state.json'])
  })

  it('reads a pane already keyed by its backend as it is, and a stopped harness\'s empty pane as none', () => {
    const pty = 'ptyhost\u0000p1\u0000%3'
    mkdirSync(join(dir, 'state'))
    writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({
      local: [
        { key: 'k1', messageId: 'm0000001', agentId: 'b', pane: pty, state: 'queued', tries: 0, nextTryAt: 0, at: 0 },
        { key: 'k2', messageId: 'm0000001', agentId: 'c', pane: '', state: 'queued', tries: 0, nextTryAt: 0, at: 0 },
        { key: 'k3', messageId: 'm0000001', agentId: 'd', pane: 'tmux\u0000%4', state: 'queued', tries: 0, nextTryAt: 0, at: 0 },
      ],
      notes: { b: { pane: pty, key: '0note-s', signature: 's' }, c: null },
    }))
    const store = new MessageStore(join(dir, 'state'))
    expect(store.state.local.map((d) => d.pane)).toEqual([pty, '', 'tmux\u0000%4'])
    expect(store.state.notes).toEqual({ b: { pane: pty, key: '0note-s', signature: 's' }, c: null })
  })

  it('keeps an unreadable file for a person to inspect, never reading it as empty', () => {
    mkdirSync(join(dir, 'state'))
    writeFileSync(join(dir, 'state', 'state.json'), '{')
    const store = new MessageStore(join(dir, 'state'))
    expect(store.state.history).toEqual([])
    expect(readdirSync(join(dir, 'state')).some((name) => name.startsWith('state.json.unreadable-'))).toBe(true)
  })

  it('keeps each tab\'s newest messages, and never one still waiting here', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.state.local.push({ key: 'k', messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 0 })
    for (let n = 2; n <= LIMITS.history + 5; n++) store.record(message(n))
    store.record(message(9_999_999, 'other'))
    const app = store.state.history.filter((e) => e.message.tabId === 'app')
    expect(app).toHaveLength(LIMITS.history + 1)
    expect(app[0].message.id).toBe('m0000001')
    expect(store.record(message(1))).toBe(app[0])
  })

  it('keeps key entries across a restart, and counts them in the tab\'s 2,000', () => {
    const store = new MessageStore(join(dir, 'state'))
    const keys = (n: number) => keysMessage({ id: `m${String(n).padStart(7, '0')}`, tabId: 'app', at: n, keys: ['2', 'Enter'],
      from: { machineId: 'm1', agentId: 'a', name: 'a', engine: 'claude', machine: 'studio' }, to: { machineId: 'm1', agentId: 'b', name: 'b' } })
    store.record(message(1))
    for (let n = 2; n <= LIMITS.history + 1; n++) store.record(keys(n))
    store.save()
    const again = new MessageStore(join(dir, 'state'))
    expect(again.state.history).toHaveLength(LIMITS.history)
    expect(again.state.history[0].message).toEqual(keys(2))
    expect(again.state.history.at(-1)!.message).toEqual(keys(LIMITS.history + 1))
  })

  it('records what became of a message per recipient; a final state is final', () => {
    const store = new MessageStore(join(dir, 'state'))
    const status = (state: 'queued' | 'delivered' | 'failed', reason?: string) => ({ messageId: 'm0000001', machineId: 'm1', agentId: 'b', state, at: 1, ...(reason ? { reason } : {}) })
    expect(store.status(status('queued'))).toBe(false)
    store.record(message(1))
    expect(store.status(status('queued'))).toBe(true)
    expect(store.status(status('queued'))).toBe(false)
    expect(store.status(status('queued', 'working'))).toBe(true)
    expect(store.status(status('delivered'))).toBe(true)
    expect(store.status(status('queued'))).toBe(false)
    expect(store.entry('m0000001')!.statuses).toEqual([status('delivered')])
  })
})
