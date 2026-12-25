// The machine list, and the one comparison the whole feature hangs on.
//
// `local` is derived, not declared, and getting it wrong is invisible: every machine — including this
// computer's own — silently reads as remote, so the dial's own row goes missing and the daemon opens a
// cloud socket to reach agents that are in this very process.
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MachineListCache, sameComputer, withStaleMarker } from './machineList.js'

// Pass-through until a test fills the disk: a write then stops part way, as ENOSPC leaves it.
const disk = vi.hoisted(() => ({ full: false }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (!disk.full) return actual.writeFileSync(...args)
      actual.writeFileSync(args[0], String(args[1]).slice(0, 8))
      throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
    },
  }
})
afterEach(() => { disk.full = false; vi.restoreAllMocks() })

const DIR = (): string => mkdtempSync(join(tmpdir(), 'machines-'))

/** The machine row a session belongs to — per (user, computer), so it is what tells two accounts apart. */
const OWNER = 'machine-of-user-a'

/** The shape `GET /api/machines` actually answers with (MachineService.toOwner). */
function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { machineId: 'm1', computerId: 'aabbccdd', name: 'office-imac', status: 'running', authMode: 'remote', ...over }
}

function ok(machines: Record<string, unknown>[]) {
  return async () => ({ status: 200, body: { machines } as Record<string, unknown> })
}

describe('sameComputer', () => {
  it('matches across the dash-and-case difference between the two sides', () => {
    // The CLI mints a dashed randomUUID; the backend de-dashes and lowercases before storing. A raw ===
    // never matches, and the symptom is that this computer never recognises itself.
    expect(sameComputer('7C9E6679-7425-40DE-944B-E07FC1F90AE7', '7c9e6679742540de944be07fc1f90ae7')).toBe(true)
  })

  it('is false for two different computers, and for nothing at all', () => {
    expect(sameComputer('aaaa', 'bbbb')).toBe(false)
    expect(sameComputer('', '')).toBe(false)          // two blanks are not the same computer
    expect(sameComputer(undefined, 'aaaa')).toBe(false)
  })
})

describe('MachineListCache', () => {
  it('tells a listener every list it takes, and a sign-out as null — a failed read tells nothing', async () => {
    const told: Array<Record<string, unknown> | null> = []
    let answer: () => Promise<{ status: number; body: Record<string, unknown> }> = ok([row()])
    const cache = new MachineListCache(() => answer(), () => 'z', () => {}, DIR())
    cache.listen((body) => told.push(body))

    await cache.refresh()
    answer = async () => { throw new Error('offline') }
    await cache.refresh()
    answer = async () => ({ status: 401, body: {} })
    await cache.refresh()

    expect(told).toEqual([{ machines: [row()] }, null])
  })

  it('marks the row whose computerId is this computer as local', async () => {
    const cache = new MachineListCache(
      ok([row({ machineId: 'mine', computerId: 'AA-BB-CC-DD' }), row({ machineId: 'other', computerId: 'ffff' })]),
      () => 'aabbccdd',
      () => {},
      DIR(),
    )
    await cache.refresh()
    expect(cache.find('mine')?.local).toBe(true)
    expect(cache.find('other')?.local).toBe(false)
  })

  it('reads `status` as liveness', async () => {
    const cache = new MachineListCache(
      ok([row({ machineId: 'up', status: 'running' }), row({ machineId: 'down', status: 'stopped' }), row({ machineId: 'huh', status: '' })]),
      () => 'zzzz', () => {}, DIR(),
    )
    await cache.refresh()
    expect(cache.find('up')?.state).toBe('ready')
    expect(cache.find('down')?.state).toBe('offline')
    expect(cache.find('huh')?.state).toBe('unknown')
  })

  it('keeps the last known rows when the backend goes away, and stops calling them live', async () => {
    // The dial must still show the machines the user saw; what it must NOT do is keep claiming they are
    // reachable. Emptying the wheel on a network blip would read as "your machines are gone".
    let fail = false
    const cache = new MachineListCache(
      async () => { if (fail) throw new Error('ECONNREFUSED'); return { status: 200, body: { machines: [row()] } } },
      () => 'zzzz', () => {}, DIR(),
    )
    await cache.refresh()
    expect(cache.list().source).toBe('backend')

    fail = true
    await cache.refresh()
    expect(cache.list().machines).toHaveLength(1)
    expect(cache.list().source).toBe('local')
    expect(cache.find('m1')?.state).toBe('unknown')
  })

  it('reports signed-out on a 401, with no rows', async () => {
    const cache = new MachineListCache(async () => ({ status: 401, body: {} }), () => 'z', () => {}, DIR())
    await cache.refresh()
    expect(cache.list()).toEqual({ machines: [], source: 'signed-out' })
  })

  it('survives a daemon restart offline by reloading its cache — as unknown, never as live', async () => {
    const dir = DIR()
    const first = new MachineListCache(ok([row()]), () => 'zzzz', () => {}, dir)
    await first.refresh()

    const second = new MachineListCache(async () => { throw new Error('offline') }, () => 'zzzz', () => {}, dir)
    expect(second.find('m1')?.name).toBe('office-imac')
    expect(second.find('m1')?.state).toBe('unknown')
  })

  it('falls back to hostname, then to a short id, for a machine with no name', async () => {
    const cache = new MachineListCache(
      ok([row({ machineId: 'a', name: '', hostname: 'thinkpad' }), row({ machineId: 'bcdef0123', name: '', hostname: '' })]),
      () => 'z', () => {}, DIR(),
    )
    await cache.refresh()
    expect(cache.find('a')?.name).toBe('thinkpad')
    expect(cache.find('bcdef0123')?.name).toBe('machine-bcdef0')
  })

  it('drops a row with no machineId rather than carrying a blank one onto the wheel', async () => {
    const cache = new MachineListCache(ok([row(), row({ machineId: undefined })]), () => 'z', () => {}, DIR())
    await cache.refresh()
    expect(cache.list().machines).toHaveLength(1)
  })

  it('does not reject when the response is nonsense', async () => {
    const log = vi.fn()
    const cache = new MachineListCache(async () => ({ status: 200, body: { nope: true } }), () => 'z', log, DIR())
    // It says what it read, as it read it (the devices' copy reads the core's this way), and keeps its rows.
    await expect(cache.refresh()).resolves.toEqual({ status: 200, body: { nope: true } })
    expect(cache.list().source).toBe('local')
    // A read that threw has nothing to say.
    const down = new MachineListCache(async () => { throw new Error('offline') }, () => 'z', log, DIR())
    await expect(down.refresh()).resolves.toBeNull()
  })

  it('says an unreachable backend by its kind, never its words', async () => {
    const log = vi.fn()
    let answer: () => Promise<{ status: number; body: Record<string, unknown> }> = ok([row()])
    const cache = new MachineListCache(() => answer(), () => 'z', log, DIR())
    await cache.refresh()
    answer = async () => { throw new Error('getaddrinfo ENOTFOUND api.example.test') }
    await cache.refresh()
    expect(log).toHaveBeenLastCalledWith('machines: unreachable (Error) — showing the last known list')
  })

  it('writes no file when it is a copy of another list', async () => {
    const dir = DIR()
    const copy = new MachineListCache(async () => ({ status: 200, body: { machines: [{ machineId: 'm1', name: 'Mine' }] } }), () => 'z', vi.fn(), dir, () => null, false)
    await copy.refresh()
    expect(copy.list().machines).toHaveLength(1)
    expect(existsSync(join(dir, 'machines.json'))).toBe(false)
  })
})

// The desktop app reads this same endpoint through the daemon, so an outage must leave it with the last
// known list rather than nothing — see `machinesListWithFallback` in cli.ts.
// Spec 2026-11-02-poll-cost Part 4.4: the fleet's own refresh may be served a list read within 45 s, and any read joins one
// already in flight; a window's read (maxAgeMs 0) still reads, so it sees a rename or a new machine at once.
describe('MachineListCache.refresh', () => {
  it('serves a list younger than maxAgeMs, reads with none, and joins a read in flight', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      const fetch = vi.fn(ok([row()]))
      const cache = new MachineListCache(fetch, () => 'z', () => {}, DIR(), () => OWNER)
      await cache.refresh()
      vi.advanceTimersByTime(44_999)
      expect(await cache.refresh({ maxAgeMs: 45_000 })).toEqual({ status: 200, body: { machines: [row()] } })
      expect(fetch).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      await cache.refresh({ maxAgeMs: 45_000 })
      expect(fetch).toHaveBeenCalledTimes(2)
      await cache.refresh({ maxAgeMs: 0 })
      await cache.refresh()
      expect(fetch).toHaveBeenCalledTimes(4)
      const [a, b] = await Promise.all([cache.refresh(), cache.refresh({ maxAgeMs: 0 })])
      expect(fetch).toHaveBeenCalledTimes(5)
      expect(a).toBe(b)
    } finally { vi.useRealTimers() }
  })

  it('reads again a list from before the clock was set back, whatever maxAgeMs', async () => {
    vi.useFakeTimers({ now: 3_600_000 })
    try {
      const fetch = vi.fn(ok([row()]))
      const cache = new MachineListCache(fetch, () => 'z', () => {}, DIR(), () => OWNER)
      await cache.refresh()
      vi.setSystemTime(1_000_000)
      await cache.refresh()
      expect(fetch).toHaveBeenCalledTimes(2)
      vi.setSystemTime(500_000)
      await cache.refresh({ maxAgeMs: 30_000 })
      expect(fetch).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  // Final review: a read that began before a rename answers with the old name; asked for after it, read again.
  it.each([['', 10], [', nor when the clock was set back meanwhile', -10_000]])('a read that must be fresh does not take one that began before it was asked for%s', async (_, clock) => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      let release!: () => void
      const answers = [async () => { await new Promise<void>(resolve => { release = resolve }); return { status: 200, body: { machines: [row()] } } },
        async () => ({ status: 200, body: { machines: [{ ...row(), name: 'Renamed' }] } })]
      const fetch = vi.fn(() => answers.shift()!())
      const cache = new MachineListCache(fetch, () => 'z', () => {}, DIR(), () => OWNER)
      const earlier = cache.refresh()
      vi.setSystemTime(1_000_000 + clock)
      const fresh = cache.refresh({ maxAgeMs: 0 })
      release()
      await earlier
      expect((await fresh)!.body).toEqual({ machines: [{ ...row(), name: 'Renamed' }] })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('serves nothing held once a read failed, nor a list another account read', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      let owner = OWNER
      let answer: () => Promise<{ status: number; body: Record<string, unknown> }> = ok([row()])
      const fetch = vi.fn(() => answer())
      const cache = new MachineListCache(fetch, () => 'z', () => {}, DIR(), () => owner)
      await cache.refresh()
      answer = async () => { throw new Error('offline') }
      await cache.refresh()
      expect(await cache.refresh({ maxAgeMs: 45_000 })).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(3)
      answer = ok([row()])
      await cache.refresh()
      owner = 'machine-of-user-b'
      await cache.refresh({ maxAgeMs: 45_000 })
      expect(fetch).toHaveBeenCalledTimes(5)
    } finally { vi.useRealTimers() }
  })
})

describe('MachineListCache last-known-good body', () => {
  it('keeps the successful response verbatim, so a fallback cannot change the wire shape', async () => {
    const dir = DIR()
    // A row carries fields the dial's ListedMachine projection drops (computerId, hostname) but the
    // desktop reads. Serving the projection back would silently break it.
    const body = { success: true, data: { machines: [row({ hostname: 'imac-office' })] } } as Record<string, unknown>
    const cache = new MachineListCache(async () => ({ status: 200, body }), () => 'aabbccdd', () => {}, dir, () => OWNER)
    await cache.refresh()

    const kept = cache.lastResponse()
    expect(kept?.body).toEqual(body)
    expect(kept!.fetchedAt).toBeGreaterThan(0)
    // And it survives a restart: the body is on disk beside the rows.
    const onDisk = JSON.parse(readFileSync(join(dir, 'machines.json'), 'utf8')) as Record<string, unknown>
    expect(onDisk.body).toEqual(body)
  })

  it('has nothing to serve until a read succeeds', async () => {
    const cache = new MachineListCache(async () => ({ status: 502, body: {} }), () => 'z', () => {}, DIR())
    await cache.refresh()
    expect(cache.lastResponse()).toBeNull()
  })

  it('reads a cache file written before this field existed, without throwing', () => {
    const dir = DIR()
    // The shape an older daemon wrote: rows only.
    writeFileSync(join(dir, 'machines.json'), JSON.stringify({ machines: [{ machineId: 'm1', name: 'old', state: 'ready', authMode: 'remote', local: false }] }))
    const cache = new MachineListCache(ok([]), () => 'z', () => {}, dir)
    expect(cache.find('m1')?.name).toBe('old')   // the wheel still draws
    expect(cache.lastResponse()).toBeNull()       // but there is no body to answer with yet
  })

  it('restores the body from disk so a daemon that starts offline can still answer', async () => {
    const dir = DIR()
    const body = { success: true, data: { machines: [row()] } } as Record<string, unknown>
    await new MachineListCache(async () => ({ status: 200, body }), () => 'aabbccdd', () => {}, dir, () => OWNER).refresh()

    const restarted = new MachineListCache(async () => ({ status: 502, body: {} }), () => 'aabbccdd', () => {}, dir, () => OWNER)
    expect(restarted.lastResponse()?.body).toEqual(body)
  })

  it('forgets the body when the session ends, so no list outlives its owner', async () => {
    const dir = DIR()
    const body = { success: true, data: { machines: [row()] } } as Record<string, unknown>
    let status = 200
    const cache = new MachineListCache(async () => ({ status, body }), () => 'aabbccdd', () => {}, dir, () => OWNER)
    await cache.refresh()
    expect(cache.lastResponse()).not.toBeNull()

    status = 401
    await cache.refresh()
    expect(cache.lastResponse()).toBeNull()
    expect(cache.list().machines).toHaveLength(0)
    // Cleared on disk too — a restart must not resurrect it.
    expect(JSON.parse(readFileSync(join(dir, 'machines.json'), 'utf8')).body).toBeNull()
  })

  it('adopt() takes a body the caller already has, and refuses one with no machines', () => {
    const cache = new MachineListCache(ok([]), () => 'aabbccdd', () => {}, DIR())
    expect(cache.adopt({ machines: [row()] })).toBe(true)
    expect(cache.find('m1')?.local).toBe(true)
    expect(cache.adopt({ nope: true })).toBe(false)
  })
})

describe('withStaleMarker', () => {
  it('marks inside `data`, which is where a local client unwraps to', () => {
    const at = Date.parse('2026-09-15T12:00:00.000Z')
    const out = withStaleMarker({ success: true, data: { machines: [row()] } }, at)
    const data = out.data as Record<string, unknown>
    expect(data.stale).toBe(true)
    expect(data.staleSince).toBe('2026-09-15T12:00:00.000Z')
    expect(out.stale).toBeUndefined()            // not at the top level, where nobody looks
    expect((data.machines as unknown[])).toHaveLength(1)   // the payload itself is untouched
  })

  it('falls back to the top level for a body that has no `data`', () => {
    const out = withStaleMarker({ machines: [row()] }, Date.parse('2026-09-15T12:00:00.000Z'))
    expect(out.stale).toBe(true)
    expect(out.staleSince).toBe('2026-09-15T12:00:00.000Z')
  })
})

// `harness logout` deletes this file, but a session can also be replaced in place — signing in as someone
// else without logging out first. Answering that with the previous account's machines would disclose them.
describe('MachineListCache account guard', () => {
  const body = { success: true, data: { machines: [row()] } } as Record<string, unknown>

  it('will not answer a different account from the list it cached for the previous one', async () => {
    const dir = DIR()
    let owner = 'machine-of-user-a';
    const cache = new MachineListCache(async () => ({ status: 200, body }), () => 'aabbccdd', () => {}, dir, () => owner)
    await cache.refresh()
    expect(cache.lastResponse()).not.toBeNull()

    owner = 'machine-of-user-b'   // same computer, different account
    expect(cache.lastResponse()).toBeNull()
  })

  it('will not answer when this session has no machine of its own to compare', async () => {
    const dir = DIR()
    const cache = new MachineListCache(async () => ({ status: 200, body }), () => 'aabbccdd', () => {}, dir, () => null)
    await cache.refresh()
    // Nothing to prove ownership with is not the same as proving it: stay quiet.
    expect(cache.lastResponse()).toBeNull()
  })

  it('will not answer from a cache written before the stamp existed', () => {
    const dir = DIR()
    writeFileSync(join(dir, 'machines.json'), JSON.stringify({ machines: [], body, fetchedAt: 1 }))
    const cache = new MachineListCache(ok([]), () => 'aabbccdd', () => {}, dir, () => OWNER)
    expect(cache.lastResponse()).toBeNull()
  })
})

describe('MachineListCache disk writes', () => {
  it('does not rewrite the file when the list has not changed', async () => {
    const dir = DIR()
    const path = join(dir, 'machines.json')
    const cache = new MachineListCache(ok([row()]), () => 'aabbccdd', () => {}, dir, () => OWNER)
    await cache.refresh()
    // A write renames a new file in, so the inode tells a rewrite; two writes in one clock tick share an mtime.
    const first = statSync(path).ino

    // The desktop asking again is the common case; an unchanged answer must cost no synchronous write.
    for (let i = 0; i < 5; i++) cache.adopt({ machines: [row()] })
    expect(statSync(path).ino).toBe(first)

    cache.adopt({ machines: [row({ machineId: 'm2' })] })   // a real change still lands
    expect(statSync(path).ino).not.toBe(first)
    expect(readFileSync(path, 'utf8')).toContain('m2')
  })
})

describe('MachineListCache file that cannot be read', () => {
  it('a torn file is set aside, not written over', () => {
    const dir = DIR()
    const path = join(dir, 'machines.json')
    writeFileSync(path, '{"machines":[{"machineId":"m1"')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cache = new MachineListCache(ok([]), () => 'aabbccdd', () => {}, dir, () => OWNER)
    expect(cache.find('m1')).toBeUndefined()

    cache.adopt({ machines: [row()] })
    expect(readFileSync(`${path}.unreadable`, 'utf8')).toBe('{"machines":[{"machineId":"m1"')
    expect(JSON.parse(readFileSync(path, 'utf8')).machines).toHaveLength(1)
  })

  // The devices' copy never writes the file: a torn one is the gateway's to set aside as it reads it.
  it('a copy of another list leaves a torn file where it is', () => {
    const dir = DIR()
    const path = join(dir, 'machines.json')
    writeFileSync(path, '{"machines":[{"machineId":"m1"')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const copy = new MachineListCache(ok([]), () => 'aabbccdd', () => {}, dir, () => OWNER, false)
    expect(copy.find('m1')).toBeUndefined()
    expect(readFileSync(path, 'utf8')).toBe('{"machines":[{"machineId":"m1"')
    expect(existsSync(`${path}.unreadable`)).toBe(false)
  })

  it('a save that fails part way leaves the old file', () => {
    const dir = DIR()
    const path = join(dir, 'machines.json')
    const cache = new MachineListCache(ok([]), () => 'aabbccdd', () => {}, dir, () => OWNER)
    cache.adopt({ machines: [row()] })
    const before = readFileSync(path, 'utf8')

    disk.full = true
    cache.adopt({ machines: [row(), row({ machineId: 'm2' })] })   // best effort: it does not throw
    disk.full = false
    expect(readFileSync(path, 'utf8')).toBe(before)
  })
})

/** Which of the owner's machines has a dial now (#5597): the rows that say so, from a read and from the live list. */
describe('MachineListCache dial', () => {
  const dials = (cache: MachineListCache): string[] => cache.list().machines.filter((m) => m.dial).map((m) => m.machineId)

  it('keeps dial from the owner\'s rows and writes it to machines.json', () => {
    const dir = DIR()
    const cache = new MachineListCache(ok([]), () => 'zzzz', () => {}, dir, () => OWNER)
    cache.adopt({ data: {
      machines: [row({ machineId: 'a', dial: true }), row({ machineId: 'b', dial: false }), row({ machineId: 'c', dial: 'yes' })],
      sharedMachines: [row({ machineId: 's', dial: true })],
    } })

    expect(dials(cache)).toEqual(['a'])
    expect(cache.find('b')).not.toHaveProperty('dial')
    expect(cache.find('s')).toBeUndefined()
    const saved = JSON.parse(readFileSync(join(dir, 'machines.json'), 'utf8')) as { machines: Array<{ machineId: string; dial?: true }> }
    expect(saved.machines.filter((m) => m.dial).map((m) => m.machineId)).toEqual(['a'])
    expect(dials(new MachineListCache(ok([]), () => 'zzzz', () => {}, dir, () => OWNER, false))).toEqual(['a'])
  })

  it('takes dial from a full live list and leaves it on a row that says nothing of it', () => {
    const cache = new MachineListCache(ok([]), () => 'zzzz', () => {}, DIR())
    cache.adopt({ machines: [row({ machineId: 'a', dial: true }), row({ machineId: 'b' })] })

    cache.applyLive([{ machineId: 'a', online: true, dial: false }, { machineId: 'b', online: true, dial: true }])
    expect(dials(cache)).toEqual(['b'])
    // A single `node_status` row carries no dial: it says only whether the machine is up.
    cache.applyLive([{ machineId: 'b', online: false }])
    expect(dials(cache)).toEqual(['b'])
    expect(cache.find('a')).not.toHaveProperty('dial')
  })

  // The row may still say the dial from before it was unplugged: no change of a dial is pushed, and the read began meanwhile.
  it.each([false, true])('reads again after a read that began before a live row said a dial, which would undo it (#5597), its row saying %s', async (dial) => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      let release!: () => void
      const answers = [async () => { await new Promise<void>((resolve) => { release = resolve }); return { status: 200, body: { machines: [row({ machineId: 'a' })] } } },
        ok([row({ machineId: 'a', dial: true })])]
      const fetch = vi.fn(() => answers.shift()!())
      const cache = new MachineListCache(fetch, () => 'zzzz', () => {}, DIR())
      cache.adopt({ machines: [row({ machineId: 'a', ...(dial && { dial }) })] })
      const before = cache.refresh()
      vi.advanceTimersByTime(10)
      cache.applyLive([{ machineId: 'a', online: true, dial: true }])
      release()
      await before
      await vi.advanceTimersByTimeAsync(0)
      expect(dials(cache)).toEqual(['a'])
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('tells a change of the dial set once', () => {
    const cache = new MachineListCache(ok([]), () => 'zzzz', () => {}, DIR())
    let told = 0
    const stop = cache.onDial(() => { told++ })

    cache.adopt({ machines: [row({ machineId: 'a', dial: true }), row({ machineId: 'b' })] })
    expect(told).toBe(1)
    const live = [{ machineId: 'a', online: true, dial: true }, { machineId: 'b', online: true, dial: false }]
    cache.applyLive(live)
    cache.applyLive(live)
    cache.adopt({ machines: [row({ machineId: 'a', dial: true }), row({ machineId: 'b' })] })
    expect(told).toBe(1)
    cache.applyLive([{ machineId: 'a', online: true, dial: false }])
    expect(told).toBe(2)

    stop()
    cache.applyLive([{ machineId: 'a', online: true, dial: true }])
    expect(told).toBe(2)
  })

  it('tells a machine that comes online on the live list, once', async () => {
    let status = 'stopped'
    const cache = new MachineListCache(async () => ({ status: 200, body: { machines: [row({ machineId: 'a', status }), row({ machineId: 'b' })] } }),
      () => 'zzzz', () => {}, DIR())
    await cache.refresh()
    const online: string[] = []
    const stop = cache.onOnline((id) => online.push(id))

    cache.applyLive([{ machineId: 'a', online: true }, { machineId: 'b', online: true }])
    cache.applyLive([{ machineId: 'a', online: true }])
    expect(online).toEqual(['a'])

    // A read that finds it up is no live edge.
    cache.applyLive([{ machineId: 'a', online: false }])
    status = 'running'
    await cache.refresh()
    expect(cache.find('a')?.state).toBe('ready')
    expect(online).toEqual(['a'])

    stop()
    cache.applyLive([{ machineId: 'a', online: false }])
    cache.applyLive([{ machineId: 'a', online: true }])
    expect(online).toEqual(['a'])
  })

  it('tells what the list had of a machine that comes online: offline, or not known', async () => {
    const cache = new MachineListCache(async () => ({ status: 200, body: { machines: [row({ machineId: 'a', status: 'stopped' }), row({ machineId: 'b', status: '' })] } }),
      () => 'zzzz', () => {}, DIR())
    await cache.refresh()
    const online: string[][] = []
    cache.onOnline((id, was) => online.push([id, was]))
    cache.applyLive([{ machineId: 'a', online: true }, { machineId: 'b', online: true }])
    expect(online).toEqual([['a', 'offline'], ['b', 'unknown']])
  })

  // #6094: both computers restart, and the lane's first list already says the late one is online.
  it('tells offline of a machine whose live state is not known, when the last list read, here from the file, says so', async () => {
    const dir = DIR()
    const machines = [row({ machineId: 'a', status: 'stopped' }), row({ machineId: 'b' })]
    await new MachineListCache(ok(machines), () => 'zzzz', () => {}, dir, () => OWNER).refresh()
    // The devices' copy, which knows no owner and writes no file.
    const copy = new MachineListCache(ok([]), () => 'zzzz', () => {}, dir, () => null, false)
    const heard: string[][] = []
    copy.onOnline((id, was) => heard.push([id, was]))
    copy.applyLive([{ machineId: 'a', online: true }, { machineId: 'b', online: true }])
    expect(heard).toEqual([['a', 'offline'], ['b', 'unknown']])
  })

  it('tells the same after a failed read, which leaves no live state known', async () => {
    let status = 200
    const cache = new MachineListCache(async () => ({ status, body: { machines: [row({ machineId: 'a', status: 'stopped' }), row({ machineId: 'b' })] } }),
      () => 'zzzz', () => {}, DIR(), () => OWNER)
    await cache.refresh()
    status = 500
    await cache.refresh()
    const heard: string[][] = []
    cache.onOnline((id, was) => heard.push([id, was]))
    cache.applyLive([{ machineId: 'a', online: true }, { machineId: 'b', online: true }])
    expect(heard).toEqual([['a', 'offline'], ['b', 'unknown']])
  })

  it('reads rows with no dial, from an old backend, as no dial', () => {
    const cache = new MachineListCache(ok([]), () => 'zzzz', () => {}, DIR())
    let told = 0
    cache.onDial(() => { told++ })

    cache.adopt({ machines: [row({ machineId: 'a' }), row({ machineId: 'b' })] })
    cache.applyLive([{ machineId: 'a', online: true }, { machineId: 'b', online: false }])

    expect(dials(cache)).toEqual([])
    expect(cache.find('a')).not.toHaveProperty('dial')
    expect(told).toBe(0)
  })
})
