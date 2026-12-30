import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { controlHolds, ControlHistoryStore } from './controlHistory.js'

// Pass-through, each call that could write a file recorded, and a read or a rename of one path made to fail: what a
// save does to its target, and what the store does when the disk refuses it.
const fsCalls = vi.hoisted(() => [] as Array<{ call: string; path: unknown; from?: unknown }>)
const refuse = vi.hoisted(() => ({ read: null as string | null, rename: null as string | null }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  const diskError = (code: string) => Object.assign(new Error(code), { code })
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { fsCalls.push({ call: 'openSync', path: args[0] }); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { fsCalls.push({ call: 'writeFileSync', path: args[0] }); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      fsCalls.push({ call: 'renameSync', path: args[1], from: args[0] })
      if (args[1] === refuse.rename) throw diskError('ENOSPC')
      return actual.renameSync(...args)
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (args[0] === refuse.read) throw diskError('EIO')
      return actual.readFileSync(...args)
    },
  }
})
const callsOn = (file: string) => fsCalls.filter(c => c.path === file)

const DAY = 86_400_000, T = Date.parse('2026-12-09T14:02:00.000Z')
const roots: string[] = []
afterEach(() => {
  refuse.read = null; refuse.rename = null
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-share-control-')); roots.push(root)
  // The daemon's data folder, made by the first save.
  const path = join(root, 'data', 'harness-share-control.json')
  const clock = { now: T }
  const open = () => new ControlHistoryStore(path, () => clock.now)
  return { path, clock, open, store: open(), at: (ms: number) => { clock.now = ms } }
}

describe('the control history', () => {
  it('records spans newest first', () => {
    const f = fixture()
    f.store.began('ken')
    f.at(T + 1000); f.store.began('ken')
    f.at(T + 2000); f.store.ended('ken', 'taken', 'MacBook Pro')
    f.at(T + 3000); f.store.ended('ken', 'released')
    f.store.ended('ana', 'released')
    const recorded = [
      { at: T + 1000, until: T + 2000, end: 'taken', by: 'MacBook Pro' },
      // A span still open when the same guest takes control again was cut off.
      { at: T, until: T + 1000, end: 'disconnected' },
    ]
    expect(f.store.spans('ken')).toEqual(recorded)
    expect(f.store.has('ana')).toBe(false)
    expect(f.store.spans('ana')).toEqual([])
    f.store.spans('ken')[0].end = 'removed'
    expect(f.store.spans('ken')[0].end).toBe('taken')
    expect(f.open().spans('ken')).toEqual(recorded)
  })

  it('keeps the last 100 spans', () => {
    const f = fixture()
    for (let i = 0; i < 101; i++) {
      f.at(T + i * 1000); f.store.began('ken'); f.store.ended('ken', 'released')
    }
    const kept = f.open().spans('ken')
    expect(kept).toHaveLength(100)
    expect(kept[0]).toEqual({ at: T + 100_000, until: T + 100_000, end: 'released' })
    expect(kept[99]).toEqual({ at: T + 1000, until: T + 1000, end: 'released' })
  })

  it('closes an open span at load and survives a damaged file', () => {
    const f = fixture()
    f.store.began('ana'); f.at(T + 1000); f.store.ended('ana', 'released')
    f.store.began('ken')
    f.at(T + 3000)
    expect(f.open().spans('ken')).toEqual([{ at: T + 1000, until: T + 3000, end: 'disconnected' }])
    expect(f.open().spans('ana')).toEqual([{ at: T, until: T + 1000, end: 'released' }])
    // The load wrote it down: a later start does not move the end.
    f.at(T + 5000)
    expect(f.open().spans('ken')).toEqual([{ at: T + 1000, until: T + 3000, end: 'disconnected' }])

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(f.path, '{')
    const fresh = f.open()
    expect(fresh.has('ken')).toBe(false)
    expect(readFileSync(`${f.path}.unreadable`, 'utf8')).toBe('{')
    expect(warn).toHaveBeenCalledWith(
      '[state] harness-share-control.json could not be read (not valid JSON); kept as harness-share-control.json.unreadable, starting empty.')
    fresh.began('ken')
    expect(JSON.parse(readFileSync(f.path, 'utf8'))).toEqual(
      { version: 1, invitations: { ken: { spans: [{ at: T + 5000, until: null, end: null }], endedAt: null } } })
  })

  // A later version may end a span in a way this one does not know: that span reads as disconnected, and the file, with
  // every invitation's history in it, stays readable.
  it('reads a span ended in a way it does not know as disconnected', () => {
    const f = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.store.began('ana'); f.at(T + 1000); f.store.ended('ana', 'released')
    f.store.began('ken'); f.at(T + 2000); f.store.ended('ken', 'taken', 'Alice Mac')
    const saved = JSON.parse(readFileSync(f.path, 'utf8'))
    saved.invitations.ken.spans[0].end = 'handed over'
    writeFileSync(f.path, JSON.stringify(saved))
    const read = f.open()
    expect(read.spans('ken')).toEqual([{ at: T + 1000, until: T + 2000, end: 'disconnected', by: 'Alice Mac' }])
    expect(read.spans('ana')).toEqual([{ at: T, until: T + 1000, end: 'released' }])
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps a history 30 days after its invitation ends', () => {
    const f = fixture()
    for (const id of ['ken', 'ana', 'bo']) { f.store.began(id); f.store.ended(id, 'released') }
    f.store.invitationEnded('ken', T + 1000)
    f.store.invitationEnded('ken', T)
    f.store.invitationEnded('ken', T + 2000)
    // Only giving the invitation again keeps its history: a span recorded since does not.
    f.store.began('ken'); f.store.ended('ken', 'removed')
    f.store.invitationEnded('ana', T)
    f.store.invitationRenewed('ana')
    f.store.invitationRenewed('bo')
    f.store.invitationEnded('nobody', T)
    f.store.invitationRenewed('nobody')

    f.at(T + 30 * DAY); f.store.prune()
    expect(f.store.has('ken')).toBe(true)
    f.at(T + 30 * DAY + 1); f.store.prune()
    expect(f.store.has('ken')).toBe(false)
    expect(f.store.spans('ken')).toEqual([])
    expect(f.store.has('ana')).toBe(true)
    expect(f.store.has('bo')).toBe(true)
    expect(f.store.has('nobody')).toBe(false)
    expect(f.open().has('ken')).toBe(false)
    expect(f.open().has('ana')).toBe(true)

    // Given again: its history continues, and ends again only when it does.
    f.store.invitationEnded('ana', T + 30 * DAY + 1)
    f.at(T + 61 * DAY); f.store.prune()
    expect(f.open().has('ana')).toBe(false)
  })

  it('lists the invitations it holds a history for', () => {
    const f = fixture()
    for (const id of ['ken', 'ana']) { f.store.began(id); f.store.ended(id, 'released') }
    f.store.invitationEnded('nobody', T)
    expect(f.store.ids()).toEqual(['ken', 'ana'])
    expect(f.open().ids()).toEqual(['ken', 'ana'])
    f.store.invitationEnded('ken', T)
    f.at(T + 30 * DAY + 1); f.store.prune()
    expect(f.store.ids()).toEqual(['ana'])
  })

  it('writes privately and whole', () => {
    const f = fixture()
    fsCalls.length = 0
    f.store.began('ken')
    const onto = callsOn(f.path)
    expect(onto.map(c => c.call)).toEqual(['renameSync'])
    expect(dirname(String(onto[0].from))).toBe(dirname(f.path))
    if (process.platform !== 'win32') {
      expect(statSync(f.path).mode & 0o777).toBe(0o600)
      expect(statSync(dirname(f.path)).mode & 0o777).toBe(0o700)
    }
  })

  it('dates spans by the wall clock', () => {
    vi.useFakeTimers({ now: T + 7000 })
    const store = new ControlHistoryStore(fixture().path)
    store.began('ken')
    expect(store.spans('ken')).toEqual([{ at: T + 7000, until: null, end: null }])
  })

  it('leaves a history it could not read as it is', () => {
    const f = fixture()
    f.store.began('ken'); f.store.ended('ken', 'released')
    const before = readFileSync(f.path, 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    refuse.read = f.path
    const unread = f.open()
    unread.began('ana')
    refuse.read = null
    expect(unread.spans('ana')).toEqual([{ at: T, until: null, end: null }])
    expect(readFileSync(f.path, 'utf8')).toBe(before)
    expect(existsSync(`${f.path}.unreadable`)).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      '[state] harness-share-control.json could not be read (EIO); left as it is, read again next time.')
  })

  // Chief learns from what the person typed, and leaves out what a guest may have (chief/decide/collect.ts): Share may be at the file meanwhile.
  it('is read by another process as it stands, an open hold too, and that writes and moves nothing', () => {
    const f = fixture()
    expect(controlHolds(f.path)).toEqual([])
    f.store.began('ana'); f.at(T + 1000); f.store.ended('ana', 'released')
    f.store.began('ken')
    const before = readFileSync(f.path, 'utf8')
    fsCalls.length = 0
    expect(controlHolds(f.path)).toEqual([{ at: T, until: T + 1000, end: 'released' }, { at: T + 1000, until: null, end: null }])
    expect([fsCalls, readFileSync(f.path, 'utf8')]).toEqual([[], before])
    f.at(T + 5000); f.store.ended('ken', 'released')
    expect(controlHolds(f.path)!.at(-1)).toEqual({ at: T + 1000, until: T + 5000, end: 'released' })
  })

  it('has dropped the oldest of a full list, so to it any time before those may have been a hold', () => {
    const f = fixture(), from = T + 5 * DAY
    const spans = Array.from({ length: 100 }, (_, i) => ({ at: from - i * 2000, until: from - i * 2000 + 1000, end: 'released' })), oldest = spans.at(-1)!
    const holds = (count: number) => {
      f.store.began('ken')
      writeFileSync(f.path, JSON.stringify({ version: 1, invitations: { ken: { spans: spans.slice(-count), endedAt: null } } }))
      return controlHolds(f.path)!.slice(-2)
    }
    expect(holds(99)).toEqual(spans.slice(-2))
    // As far back as a guest could be given control at all.
    expect(holds(100)).toEqual([oldest, { at: Date.UTC(2026, 11, 10), until: oldest.at, end: null }])
  })

  it('is null to it where it cannot be read, and for 30 days after Share put such a file aside', () => {
    const f = fixture(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.store.began('ken')
    refuse.read = f.path
    expect(controlHolds(f.path, T)).toBeNull()
    refuse.read = null
    writeFileSync(f.path, '{')
    expect(controlHolds(f.path, T)).toBeNull()
    expect([existsSync(`${f.path}.unreadable`), warn.mock.calls]).toEqual([false, []])
    // Share begins, puts it aside and has none of what was in it.
    f.open().began('ana')
    utimesSync(`${f.path}.unreadable`, new Date(T), new Date(T))
    expect(controlHolds(f.path, T + 30 * DAY - 1)).toBeNull()
    expect(controlHolds(f.path, T + 30 * DAY)).toEqual([{ at: T, until: null, end: null }])
  })

  it('keeps recording when the file cannot be written', () => {
    const f = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    refuse.rename = f.path
    expect(() => f.store.began('ken')).not.toThrow()
    expect(f.store.spans('ken')).toEqual([{ at: T, until: null, end: null }])
    expect(warn).toHaveBeenCalledWith('[share] the control history could not be saved (ENOSPC)')
    refuse.rename = null
    f.at(T + 1000); f.store.ended('ken', 'released')
    expect(f.open().spans('ken')).toEqual([{ at: T, until: T + 1000, end: 'released' }])
  })
})
