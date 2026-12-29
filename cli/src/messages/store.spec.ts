import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keysMessage } from './keys.js'
import type { LogTab } from './logTabs.js'
import { LIMITS, parseMessage, type Message } from './model.js'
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

const SHA = '0123456789abcdef'.repeat(4)
/** A message with a file, for an agent on another machine of the account. */
const fileMessage = (n: number): Message => ({ ...message(n), to: [{ machineId: 'm2', agentId: 'c', name: 'c' }],
  file: { name: 'build.zip', size: 1_048_576, sha256: SHA } })
const handOver = { messageId: 'm0000001', machineId: 'm2', nextTryAt: 0, tries: 0, file: { name: 'build.zip', size: 1_048_576, sha256: SHA } }

/** What a release without files leaves of `state.json` after its load and its first save: only the keys it knows, and
 *  each history message without `file`, which its `parseMessage` does not know. */
function savedByReleaseWithoutFiles(path: string): void {
  const state = JSON.parse(readFileSync(path, 'utf8')) as { history: Array<{ message: Message; statuses: unknown[] }>; local: unknown; outbox: unknown; noted: unknown; notes: unknown }
  writeFileSync(path, JSON.stringify({
    history: state.history.map(({ message: { file: _file, ...known }, statuses }) => ({ message: known, statuses })),
    local: state.local, outbox: state.outbox, noted: state.noted, notes: state.notes,
  }))
}

describe('Agent Messages\' saved state', () => {
  // #6168: what was typed into an agent, by its hash, lives and goes with the message's entry.
  it('keeps the hash of what was typed into an agent through a restart, and reads back only hashes', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.typedInto('m0000001', 'b', 'a'.repeat(64))
    store.typedInto('m0000009', 'b', 'b'.repeat(64))
    store.save()
    expect(new MessageStore(join(dir, 'state')).entry('m0000001')!.typed).toEqual({ b: 'a'.repeat(64) })
    writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({ history: [{ message: message(2), typed: { b: 'not a hash', c: 'c'.repeat(64) } }, { message: message(3), typed: 'x' }] }))
    const read = new MessageStore(join(dir, 'state'))
    expect(read.entry('m0000002')!.typed).toEqual({ c: 'c'.repeat(64) })
    expect(read.entry('m0000003')!.typed).toBeUndefined()
  })

  it('starts empty, saves privately, and reads back only what parses', () => {
    const store = new MessageStore(join(dir, 'state'))
    expect(store.state).toEqual({ history: [], local: [], outbox: [], fileOutbox: [], noted: {}, notes: {} })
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
    expect(partial.state).toEqual({ history: [{ message: message(2), statuses: [] }], local: [], outbox: [], fileOutbox: [], noted: {}, notes: {} })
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

  // #5112: a send saved the state about four times, one of them unchanged; on a disk other processes keep flushing, each
  // rename took ~45 ms.
  it('a save that changes nothing writes nothing; one that failed is written again', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.save()
    disk.touched = []
    store.save()
    expect(disk.touched).toEqual([])
    store.record(message(2))
    disk.full = true
    expect(() => store.save()).toThrow(/ENOSPC/)
    disk.full = false
    disk.touched = []
    store.save()
    expect(disk.touched.filter((t) => t.startsWith('rename '))).toEqual([`rename ${store.file}`])
    expect(new MessageStore(join(dir, 'state')).state.history.map((e) => e.message.id)).toEqual(['m0000001', 'm0000002'])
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

  it('reads back a hold\'s start only as a time: anything else is no hold, never a length of NaN (#5747)', () => {
    mkdirSync(join(dir, 'state'))
    const held = (key: string, heldAt: unknown) => ({ key, messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 0, heldAt })
    writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({
      local: [held('k1', 5_000), held('k2', '5000'), held('k3', null), held('k4', { at: 1 }), held('k5', 1e400)],
    }))
    const store = new MessageStore(join(dir, 'state'))
    expect(store.state.local.map((d) => d.heldAt)).toEqual([5_000, undefined, undefined, undefined, undefined])
    expect(store.state.local.map((d) => 'heldAt' in d)).toEqual([true, false, false, false, false])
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

  it('an entry is under each of its tabs, once', () => {
    const store = new MessageStore(join(dir, 'state'))
    // Both ends on this computer, the sender in T1, the recipient in T3.
    const across: LogTab[] = [{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }, { tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }]
    const entry = store.record(message(1, 'T1'), across)
    const plain = store.record(message(2, 'T2'))
    expect(store.tabsOf(entry)).toEqual(['T1', 'T3'])
    expect(store.tabsOf(plain)).toEqual(['T2'])
    expect(store.rows('T1')).toStrictEqual([{ entry, tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }])
    expect(store.rows('T3')).toStrictEqual([{ entry, tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }])
    expect(store.rows('T2')).toStrictEqual([{ entry: plain, tabId: 'T2' }])
    expect(store.rows('T4')).toEqual([])
    expect(store.rows(null).map((r) => [r.entry.message.id, r.tabId])).toEqual([['m0000001', 'T1'], ['m0000001', 'T3'], ['m0000002', 'T2']])
    // A retry is the same entry: it changes nothing.
    expect(store.record(message(1, 'T1'), [{ tabId: 'T4' }])).toBe(entry)
    expect(store.tabsOf(entry)).toEqual(['T1', 'T3'])
  })

  it('keeps each tab\'s newest 2,000, counting an entry in each tab it is under', () => {
    const store = new MessageStore(join(dir, 'state'))
    // The oldest is in T1 and marked in T2; the next waits here; the third came here from T9 into T1 alone.
    store.record(message(1, 'T1'), [{ tabId: 'T1' }, { tabId: 'T2', other: { way: 'to', tabIds: ['T1'] } }])
    store.record(message(2, 'T1'))
    store.state.local.push({ key: 'k', messageId: 'm0000002', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 0 })
    store.record(message(3, 'T9'), [{ tabId: 'T1', other: { way: 'from', tabIds: ['T9'] } }])
    for (let n = 4; n <= LIMITS.history; n++) store.record(message(n, 'T1'))
    expect(store.rows('T1')).toHaveLength(LIMITS.history)
    // One more, in T1 and T3: the oldest leaves T1, and is still under T2.
    const across = store.record(message(LIMITS.history + 1, 'T1'),
      [{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }, { tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }])
    expect(store.tabsOf(store.entry('m0000001')!)).toEqual(['T2'])
    expect(store.rows('T2').map((r) => r.entry.message.id)).toEqual(['m0000001'])
    expect(store.rows('T3')).toStrictEqual([{ entry: across, tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }])
    // Two more in T1: the waiting one is kept, and the one whose last tab is T1 goes.
    store.record(message(LIMITS.history + 2, 'T1'))
    store.record(message(LIMITS.history + 3, 'T1'))
    expect(store.entry('m0000002')).toBeDefined()
    expect(store.entry('m0000003')).toBeUndefined()
    expect(store.state.history.some((e) => e.message.id === 'm0000003')).toBe(false)
    expect(store.rows('T1')).toHaveLength(LIMITS.history + 1)
    expect(store.rows('T1')[0].entry.message.id).toBe('m0000002')
  })

  it('an entry from before log tabs is under its message\'s tab', () => {
    mkdirSync(join(dir, 'state'))
    writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({ history: [{ message: message(1, 'T1'), statuses: [] }] }))
    const store = new MessageStore(join(dir, 'state'))
    const entry = store.entry('m0000001')!
    expect(entry).toStrictEqual({ message: message(1, 'T1'), statuses: [] })
    expect(store.tabsOf(entry)).toEqual(['T1'])
    expect(store.rows('T1')).toStrictEqual([{ entry, tabId: 'T1' }])
  })

  it('reads back the tabs it saved; a bad tabs field is dropped and the entry kept under its message\'s tab', () => {
    const store = new MessageStore(join(dir, 'state'))
    const received: LogTab[] = [{ tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }, { tabId: 'T4', other: { way: 'from', tabIds: ['T1'] } }]
    store.record(message(1, 'T1'), received)
    // A message with a file is kept in its own file, with its tabs.
    store.record({ ...fileMessage(2), tabId: 'T1' }, [{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }])
    store.save()
    const again = new MessageStore(join(dir, 'state'))
    expect(again.entry('m0000001')!.tabs).toEqual(received)
    expect(again.rows('T4').map((r) => r.entry.message.id)).toEqual(['m0000001'])
    expect(again.entry('m0000002')!.tabs).toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }])
    writeFileSync(store.file, JSON.stringify({ history: [
      { message: message(3, 'T1'), statuses: [], tabs: [{ tabId: 'T3', other: { way: 'sideways', tabIds: ['T1'] } }] },
      { message: message(4, 'T1'), statuses: [], tabs: 'T3' },
    ] }))
    const partial = new MessageStore(join(dir, 'state'))
    expect(partial.state.history.filter((e) => !e.message.file)).toStrictEqual([{ message: message(3, 'T1'), statuses: [] }, { message: message(4, 'T1'), statuses: [] }])
    expect(partial.rows('T1').map((r) => r.entry.message.id)).toEqual(['m0000002', 'm0000003', 'm0000004'])
    expect(partial.rows('T3')).toEqual([])
  })

  it('what a release without log tabs reads', () => {
    const store = new MessageStore(join(dir, 'state'))
    // Received from T1 into the recipient's T3: the tab it came from is the message's own.
    store.record(message(1, 'T1'), [{ tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }])
    store.save()
    const saved = JSON.parse(readFileSync(store.file, 'utf8')) as { history: Array<{ message: unknown }> }
    const read = parseMessage(saved.history[0].message)
    expect(read).toEqual(message(1, 'T1'))
    expect(read!.tabId).toBe('T1')
  })

  it('keeps a file message\'s hand-overs apart from the outbox a release without files reads', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(fileMessage(1))
    store.state.fileOutbox.push(handOver, { ...handOver, machineId: 'bob-mini', sharedTabId: 'a'.repeat(24), resent: true })
    store.save()
    const state = JSON.parse(readFileSync(store.file, 'utf8'))
    expect(Object.keys(state)).not.toContain('fileOutbox')
    expect(state.outbox).toEqual([])
    const saved = join(dir, 'state', 'file-outbox.json')
    expect(JSON.parse(readFileSync(saved, 'utf8'))).toEqual([
      { messageId: 'm0000001', machineId: 'm2', nextTryAt: 0, tries: 0, file: { name: 'build.zip', size: 1_048_576, sha256: SHA } },
      { messageId: 'm0000001', machineId: 'bob-mini', nextTryAt: 0, tries: 0, sharedTabId: 'a'.repeat(24), resent: true,
        file: { name: 'build.zip', size: 1_048_576, sha256: SHA } },
    ])
    expect(statSync(saved).mode & 0o777).toBe(0o600)
    // Its message is far more than 7 days old: still read back, for the service to end it with FILE_EXPIRED.
    expect(new MessageStore(join(dir, 'state')).state.fileOutbox).toEqual(store.state.fileOutbox)
  })

  it('writes the files kept apart before the state, and only when they changed', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.save()
    // A machine that never sent or received a file holds no file kept apart.
    expect(readdirSync(join(dir, 'state'))).toEqual(['state.json'])
    store.record(fileMessage(2))
    store.state.fileOutbox.push({ ...handOver, messageId: 'm0000002' })
    store.record(message(3))
    disk.touched = []
    store.save()
    // A stop after the hand-overs leaves one whose message is not kept yet, which the next load drops; the other order
    // would leave a file message waiting with nothing to send it.
    expect(disk.touched.filter((t) => t.startsWith('rename '))).toEqual([`rename ${join(dir, 'state', 'file-outbox.json')}`,
      `rename ${join(dir, 'state', 'file-messages.json')}`, `rename ${store.file}`])
    disk.touched = []
    store.record(message(4))
    store.save()
    expect(disk.touched.filter((t) => t.includes(join(dir, 'state', 'file-')))).toEqual([])
  })

  it('a release without files sees neither a file message nor its hand-overs, and leaves both for the next release', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(fileMessage(1))
    store.state.fileOutbox.push(handOver)
    store.save()
    savedByReleaseWithoutFiles(store.file)
    expect(JSON.parse(readFileSync(store.file, 'utf8'))).toMatchObject({ history: [], outbox: [] })
    const upgraded = new MessageStore(join(dir, 'state'))
    expect(upgraded.state.fileOutbox).toEqual([handOver])
    expect(upgraded.entry('m0000001')!.message.file).toEqual({ name: 'build.zip', size: 1_048_576, sha256: SHA })
  })

  it('keeps a file message to be delivered here, and its deliveries, out of the state a release without files reads', () => {
    const store = new MessageStore(join(dir, 'state'))
    // Received here, or sent here to an agent of this machine; then a message without a file. Both wait for b.
    const here: Message = { ...fileMessage(1), to: [{ machineId: 'm1', agentId: 'b', name: 'b' }] }
    const queued = { messageId: 'm0000001', machineId: 'm1', agentId: 'b', state: 'queued' as const, at: 1 }
    store.record(here)
    store.status(queued)
    store.state.local.push({ key: 'k1', messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 1 })
    store.record(message(2))
    store.state.local.push({ key: 'k2', messageId: 'm0000002', agentId: 'b', pane: '%1', state: 'queued', tries: 0, nextTryAt: 0, at: 2 })
    disk.touched = []
    store.save()
    // A release without files reads `state.json` alone: it types nothing of the file message, and `harness send` alone,
    // which lists the history's messages still waiting for the agent, gives none of its text without its file.
    const saved = JSON.parse(readFileSync(store.file, 'utf8')) as { history: Array<{ message: Message }>; local: Array<{ messageId: string }> }
    expect(saved.local.map((d) => d.messageId)).toEqual(['m0000002'])
    expect(saved.history.map((e) => e.message.id)).toEqual(['m0000002'])
    // Kept apart whole, message and delivery in one file, written before `state.json` as every file kept apart is.
    const kept = join(dir, 'state', 'file-messages.json')
    expect(disk.touched.filter((t) => t.startsWith('rename '))).toEqual([`rename ${kept}`, `rename ${store.file}`])
    expect(statSync(kept).mode & 0o777).toBe(0o600)
    savedByReleaseWithoutFiles(store.file)
    // Upgraded: the message, its file and its delivery are back, each in its place in time.
    const upgraded = new MessageStore(join(dir, 'state'))
    expect(upgraded.state.history).toEqual([{ message: here, statuses: [queued] }, { message: message(2), statuses: [] }])
    expect(upgraded.state.local.map((d) => [d.key, d.state, d.pane])).toEqual([['k1', 'queued', 'tmux\u0000%1'], ['k2', 'queued', 'tmux\u0000%1']])
    for (let n = 3; n <= LIMITS.history + 2; n++) upgraded.record(message(n))
    expect(upgraded.entry('m0000001')).toBeDefined()
    // Delivered, it stays where it is kept: no delivery moves between the two files.
    upgraded.state.local[0].state = 'delivered'
    upgraded.save()
    expect((JSON.parse(readFileSync(upgraded.file, 'utf8')) as typeof saved).local.map((d) => d.messageId)).toEqual(['m0000002'])
    expect(new MessageStore(join(dir, 'state')).state.local.map((d) => [d.key, d.state])).toEqual([['k1', 'delivered'], ['k2', 'queued']])
  })

  it('keeps a file message apart only while the history and the queue keep it', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record({ ...fileMessage(1), to: [{ machineId: 'm1', agentId: 'b', name: 'b' }] })
    store.state.local.push({ key: 'k', messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'delivered', tries: 1, nextTryAt: 0, at: 1 })
    store.save()
    // Its delivery finished a day ago, so the mailbox let it go; 2,000 newer messages in its tab, so the history too.
    store.state.local = []
    for (let n = 2; n <= LIMITS.history + 1; n++) store.record(message(n))
    store.save()
    expect(JSON.parse(readFileSync(join(dir, 'state', 'file-messages.json'), 'utf8'))).toEqual({ history: [], local: [] })
  })

  it('keeps a finished delivery where it was once the history lets its message go', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record({ ...fileMessage(1), to: [{ machineId: 'm1', agentId: 'b', name: 'b' }] })
    store.record(message(2))
    store.state.local.push({ key: 'k1', messageId: 'm0000001', agentId: 'b', pane: '%1', state: 'delivered', tries: 1, nextTryAt: 0, at: 1 },
      { key: 'k2', messageId: 'm0000002', agentId: 'b', pane: '%1', state: 'delivered', tries: 1, nextTryAt: 0, at: 2 })
    store.save()
    // 2,000 newer messages in their tab within the day the mailbox keeps a finished delivery: the history lets both
    // messages go. Moved to the other file, a delivery a stop between the two writes catches is lost, and the message
    // handed over again is delivered twice.
    for (let n = 3; n <= LIMITS.history + 2; n++) store.record(message(n))
    expect([store.entry('m0000001'), store.entry('m0000002')]).toEqual([undefined, undefined])
    store.save()
    const local = (path: string): string[] => (JSON.parse(readFileSync(path, 'utf8')) as { local: Array<{ key: string }> }).local.map((d) => d.key)
    const kept = join(dir, 'state', 'file-messages.json')
    expect([local(kept), local(store.file)]).toEqual([['k1'], ['k2']])
    new MessageStore(join(dir, 'state')).save()
    expect([local(kept), local(store.file)]).toEqual([['k1'], ['k2']])
  })

  it('drops a hand-over without a sound file header, or whose message is no longer kept', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(fileMessage(1))
    store.save()
    const { file: _file, ...noFile } = handOver
    writeFileSync(join(dir, 'state', 'file-outbox.json'), JSON.stringify([
      null, { ...noFile, machineId: 'm3' }, { ...handOver, machineId: 'm4', file: { ...handOver.file, sha256: SHA.slice(1) } },
      { ...handOver, messageId: 'm0000009' }, { ...handOver, machineId: 'm5', sharedTabId: 7 }, handOver,
    ]))
    expect(new MessageStore(join(dir, 'state')).state.fileOutbox).toEqual([handOver])
  })

  it('sets an unreadable file kept apart aside, and still reads the state', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(message(1))
    store.save()
    writeFileSync(join(dir, 'state', 'file-outbox.json'), '[')
    writeFileSync(join(dir, 'state', 'file-messages.json'), '{')
    const again = new MessageStore(join(dir, 'state'))
    expect(again.state.history.map((e) => e.message.id)).toEqual(['m0000001'])
    expect(again.state.fileOutbox).toEqual([])
    const names = readdirSync(join(dir, 'state'))
    expect(names).toContain('state.json')
    expect(names.some((name) => name.startsWith('file-outbox.json.unreadable-'))).toBe(true)
    expect(names.some((name) => name.startsWith('file-messages.json.unreadable-'))).toBe(true)
  })

  it('never drops from the history a file message still waiting to be handed over', () => {
    const store = new MessageStore(join(dir, 'state'))
    store.record(fileMessage(1))
    store.state.fileOutbox.push(handOver)
    for (let n = 2; n <= LIMITS.history + 1; n++) store.record(message(n))
    expect(store.entry('m0000001')).toBeDefined()
    expect(store.state.history.filter((e) => e.message.tabId === 'app')).toHaveLength(LIMITS.history + 1)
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
