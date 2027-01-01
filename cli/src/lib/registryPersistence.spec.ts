import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import type { BigIntStats, Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'

const interleave = vi.hoisted(() => ({
  read: undefined as undefined | ((path: string, value: unknown) => Promise<unknown>),
  stat: undefined as undefined | ((path: string, value: unknown) => Promise<unknown>),
  // The lock's synchronous looks (lockNow, the identity a writer keeps); a look that finds nothing is not handed in.
  statSync: undefined as undefined | ((path: string, value: Stats | BigIntStats) => Stats | BigIntStats),
  phase: undefined as undefined | ((path: string, phase: string) => Promise<void>),
  // The lock is published by a synchronous rename, straight after the look that finds no lock.
  rename: undefined as undefined | ((from: string, to: string) => void),
  // A file Windows still holds (an antivirus, an indexer) throws EBUSY at its removal, by whichever call removes it.
  remove: undefined as undefined | ((path: string) => void),
}))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
      const value = actual.lstatSync(...args)
      return value && interleave.statSync ? interleave.statSync(String(args[0]), value) : value
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      interleave.rename?.(String(args[0]), String(args[1]))
      return actual.renameSync(...args)
    },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      interleave.remove?.(String(args[0]))
      return actual.rmSync(...args)
    },
    rmdirSync: (...args: Parameters<typeof actual.rmdirSync>) => {
      interleave.remove?.(String(args[0]))
      return actual.rmdirSync(...args)
    },
    unlinkSync: (...args: Parameters<typeof actual.unlinkSync>) => {
      interleave.remove?.(String(args[0]))
      return actual.unlinkSync(...args)
    },
  }
})
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      interleave.remove?.(String(args[0]))
      return actual.rm(...args)
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const value = await actual.mkdir(...args)
      await interleave.phase?.(String(args[0]), 'mkdir')
      return value
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const value = await actual.readFile(...args)
      return interleave.read ? interleave.read(String(args[0]), value) : value
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const value = await actual.lstat(...args)
      return interleave.stat ? interleave.stat(String(args[0]), value) : value
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      await interleave.phase?.(String(args[0]), 'open')
      const write = handle.writeFile.bind(handle), sync = handle.sync.bind(handle)
      handle.writeFile = async (...options) => { await write(...options); await interleave.phase?.(String(args[0]), 'write') }
      handle.sync = async () => { await sync(); await interleave.phase?.(String(args[0]), 'sync') }
      const readBytes = handle.read.bind(handle)
      handle.read = (async (...options: Parameters<typeof handle.read>) => {
        const value = await readBytes(...options)
        return interleave.read && value.bytesRead > 0 ? interleave.read(String(args[0]), value) : value
      }) as typeof handle.read
      const read = handle.readFile.bind(handle)
      handle.readFile = (async (...options: Parameters<typeof handle.readFile>) => {
        const value = await read(...options)
        return interleave.read ? interleave.read(String(args[0]), value) : value
      }) as typeof handle.readFile
      return handle
    },
  }
})

import { RegistryWriteQueue, prepareRegistryImage, registryFileLock } from './registryPersistence.js'
import { RENAME_TRIES, RENAME_WAIT_MS } from './secureState.js'
let directory: string, lock: string, owner: string
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const deadline = (ms = 5_000) => {
  const expires = performance.now() + ms
  return { expires, check: () => { if (performance.now() >= expires) throw new Error('fixture deadline') } }
}
const publish = (token: string, pid = process.pid) => writeFileSync(owner,
  JSON.stringify({ token, pid, startMarker: '' }), { mode: 0o600 })
/** The folder a phase at [path] works in, when it is this process's temporary lock folder. */
const temporaryAt = (path: string, phase: string) => {
  const folder = phase === 'mkdir' ? path : basename(path) === 'owner.json' ? dirname(path) : ''
  return dirname(folder) === directory && basename(folder).startsWith(`registry.json.lock.${process.pid}.`)
    && folder.endsWith('.tmp') ? folder : null
}
const lockEntries = () => readdirSync(directory).filter(name => name.startsWith('registry.json.lock'))
const replace = () => {
  rmSync(lock, { recursive: true, force: true })
  mkdirSync(lock, { mode: 0o700 })
  publish('replacement-owner')
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'registry-lock-interleave-'))
  lock = join(directory, 'registry.json.lock')
  owner = join(lock, 'owner.json')
})
afterEach(() => {
  interleave.read = undefined
  interleave.stat = undefined
  interleave.statSync = undefined
  interleave.phase = undefined
  interleave.rename = undefined
  interleave.remove = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('does not remove a replacement lock after its cleanup read has yielded', async () => {
  const entered = deferred(), release = deferred()
  let cleanup = false
  interleave.read = async (path, value) => {
    if (path === owner && cleanup) { entered.resolve(); await release.promise }
    return value
  }
  const committed = registryFileLock(directory, deadline(), async () => { cleanup = true; return 'committed' })
  await entered.promise
  replace()
  release.resolve()
  expect(await committed).toBe('committed')
  expect(existsSync(owner)).toBe(true)
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('replacement-owner')
})

it('does not reclaim an ownerless directory after its owner was published during inspection', async () => {
  mkdirSync(lock, { mode: 0o700 })
  const old = new Date(Date.now() - 10_000)
  utimesSync(lock, old, old)
  const entered = deferred(), release = deferred()
  let inspections = 0
  interleave.stat = async (path, value) => {
    if (path === lock && ++inspections === 2) { entered.resolve(); await release.promise }
    return value
  }
  const apply = vi.fn(async () => {})
  const committed = registryFileLock(directory, deadline(500), apply)
  const settled = committed.catch(error => error)
  await entered.promise
  publish('late-owner')
  release.resolve()
  expect(await settled).toBeInstanceOf(Error)
  expect(apply).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('late-owner')
})

it('does not reclaim a replacement after a dead owner recheck yielded', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('dead-owner', 2_147_483_647)
  const entered = deferred(), release = deferred()
  let reads = 0
  interleave.read = async (path, value) => {
    if (path === owner && ++reads === 2) { entered.resolve(); await release.promise }
    return value
  }
  const apply = vi.fn(async () => {})
  const committed = registryFileLock(directory, deadline(500), apply)
  const settled = committed.catch(error => error)
  await entered.promise
  replace()
  release.resolve()
  expect(await settled).toBeInstanceOf(Error)
  expect(apply).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('replacement-owner')
})

// NTFS gives ids above 2^53, which a Number stat rounds: another folder in the lock's place read as the lock looked at.
it('does not reclaim a dead owner\'s lock whose second look answers another id that rounds alike (#5007)', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('dead-owner', 2_147_483_647)
  interleave.stat = async (path, value) => path === lock ? withIno(value as Stats | BigIntStats, LARGE_INO) : value
  interleave.statSync = (path, value) => path === lock ? withIno(value, NEAR_INO) : value
  const apply = vi.fn(async () => {})
  expect(await registryFileLock(directory, deadline(500), apply).catch((error) => error)).toBeInstanceOf(Error)
  expect(apply).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('dead-owner')
})

it('privately reads and bounds the owner at final publication', async () => {
  await registryFileLock(directory, deadline(), async checkOwner => {
    const contents = readFileSync(owner, 'utf8')
    writeFileSync(owner, contents + ' '.repeat(8_192))
    expect(checkOwner).toThrow()
    writeFileSync(owner, contents)
    const outside = join(directory, 'outside-owner')
    writeFileSync(outside, contents, { mode: 0o600 })
    rmSync(owner)
    symlinkSync(outside, owner)
    expect(checkOwner).toThrow()
    rmSync(owner)
    writeFileSync(owner, contents, { mode: 0o600 })
  })
})

it('holds a lock with unexpected contents without walking or removing them', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await registryFileLock(directory, deadline(), async () => {
    mkdirSync(join(lock, 'unexpected'), { mode: 0o700 })
    writeFileSync(join(lock, 'unexpected', 'keep'), 'keep')
  })
  expect(existsSync(owner)).toBe(true)
  expect(readFileSync(join(lock, 'unexpected', 'keep'), 'utf8')).toBe('keep')
  expect(warn).toHaveBeenCalledWith('[registry] lock cleanup refused unexpected contents')
  warn.mockRestore()
})

it('expires queued replies without running them and retains active ownership until settlement', async () => {
  vi.useFakeTimers()
  const queue = new RegistryWriteQueue(), active = deferred()
  const first = queue.run(async limit => { await active.promise; limit.check() }).catch(error => error)
  const expired = vi.fn(async () => {})
  const second = queue.run(expired).catch(error => error)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await first).toBeInstanceOf(Error)
  expect(await second).toBeInstanceOf(Error)
  expect(expired).not.toHaveBeenCalled()
  const next = vi.fn(async () => 'next')
  const third = queue.run(next)
  expect(next).not.toHaveBeenCalled()
  active.resolve()
  expect(await third).toBe('next')
  expect(expired).not.toHaveBeenCalled()
})

it('admits at most 64 queued operations behind the unsettled writer', async () => {
  const queue = new RegistryWriteQueue(), active = deferred()
  const first = queue.run(async () => active.promise)
  const queued = Array.from({ length: 64 }, () => queue.run(async () => 'accepted'))
  const overflow = vi.fn(async () => 'overflow')
  await expect(queue.run(overflow)).rejects.toThrow('queue is full')
  expect(overflow).not.toHaveBeenCalled()
  active.resolve()
  await first
  expect(await Promise.all(queued)).toEqual(Array(64).fill('accepted'))
})

it.each(['mkdir', 'write', 'sync'])('does not publish after the deadline expires during owner %s', async phase => {
  const entered = deferred(), release = deferred()
  let expired = false, folder = ''
  interleave.phase = async (path, at) => {
    if (at !== phase || !temporaryAt(path, at)) return
    folder = temporaryAt(path, at)!
    entered.resolve(); await release.promise
  }
  const apply = vi.fn(async () => 'must not publish')
  const settled = registryFileLock(directory, { expires: performance.now() + 5_000,
    check: () => { if (expired) throw new Error('fixture deadline') } }, apply).catch(error => error)
  await entered.promise
  expired = true
  expect(existsSync(folder)).toBe(true)
  release.resolve()
  expect(await settled).toBeInstanceOf(Error)
  expect(apply).not.toHaveBeenCalled()
  expect(lockEntries()).toEqual([])
})

// Run 45396848621 (Linux CI, a loaded runner): a lock nobody held was reported busy straight after its own owner fsync.
it('a lock nobody holds is taken when its own owner fsync ends 2.5 s in, inside the writer\'s deadline', async () => {
  const entered = deferred(), release = deferred(), begun = performance.now()
  interleave.phase = async (path, at) => {
    if (at === 'sync' && temporaryAt(path, at)) { entered.resolve(); await release.promise }
  }
  // The 2.5 s setup is also logged as a slow lock phase.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const apply = vi.fn(async () => 'entered')
  const result = registryFileLock(directory, deadline(), apply).catch(error => error)
  await entered.promise
  vi.spyOn(performance, 'now').mockReturnValue(begun + 2_500)
  release.resolve()
  expect(await result).toBe('entered')
  expect(apply).toHaveBeenCalledOnce()
  expect(lockEntries()).toEqual([])
})

it('an owner fsync that ends past the writer\'s deadline does not publish, and fails as the deadline, not as busy', async () => {
  const entered = deferred(), release = deferred(), limit = deadline()
  interleave.phase = async (path, at) => {
    if (at === 'sync' && temporaryAt(path, at)) { entered.resolve(); await release.promise }
  }
  const apply = vi.fn(async () => {})
  const result = registryFileLock(directory, limit, apply).catch(error => error)
  await entered.promise
  vi.spyOn(performance, 'now').mockReturnValue(limit.expires + 500)
  release.resolve()
  expect(await result).toMatchObject({ message: 'fixture deadline' })
  expect(apply).not.toHaveBeenCalled()
  expect(lockEntries()).toEqual([])
})

it('a held lock is busy 2 s after it is first found held, not 2 s after the call began', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('held')
  const limit = deadline(), begun = performance.now()
  // The time since the call began, kept apart from begun: in floating point, begun + 3_600 - begun is not always 3_600.
  let elapsed = 0
  vi.spyOn(performance, 'now').mockImplementation(() => begun + elapsed)
  // Building its own owner takes 1.5 s, so the lock is first found held 1.5 s in.
  interleave.phase = async (path, at) => { if (at === 'sync' && temporaryAt(path, at)) elapsed = 1_500 }
  // Each busy turn looks at the lock once, and each look moves the clock on: past the call's 2 s, short of the first
  // busy turn's 2 s, then past it. Any later look is past the writer's deadline, which ends a wait with no busy bound.
  const looks = [2_100, 3_400, 3_600]
  interleave.stat = async (path, value) => {
    if (path === lock) elapsed = looks.shift() ?? 6_000
    return value
  }
  const apply = vi.fn(async () => {})
  expect(await registryFileLock(directory, limit, apply).catch(error => error))
    .toMatchObject({ message: expect.stringContaining('registry lock is busy') })
  expect(elapsed).toBe(3_600)
  expect(apply).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('held')
  expect(lockEntries()).toEqual(['registry.json.lock'])
})

// Run 46889845591 (Linux CI): under 2 s of deadline, the busy window ends with it, and a writer descheduled between
// the deadline's clock read and the busy window's answered busy for what was its caller's deadline.
it('a busy window that ends with the deadline fails as the deadline, not as busy', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('held')
  const begun = performance.now(), expires = begun + 1_000
  let elapsed = 0, looked = false
  vi.spyOn(performance, 'now').mockImplementation(() => begun + elapsed)
  interleave.stat = async (path, value) => { if (path === lock) looked = true; return value }
  // Once the held lock is seen, a check passes and the writer is then held until the deadline.
  const limit = { expires, check: () => {
    if (performance.now() >= expires) throw new Error('fixture deadline')
    if (looked) elapsed = 1_000
  } }
  const apply = vi.fn(async () => {})
  expect(await registryFileLock(directory, limit, apply).catch(error => error))
    .toMatchObject({ message: 'fixture deadline' })
  expect(apply).not.toHaveBeenCalled()
})

it('a lock is never there without its owner', async () => {
  const violations: string[] = []
  const look = (at: string) => {
    if (!existsSync(lock)) return
    try {
      const saved = JSON.parse(readFileSync(owner, 'utf8'))
      if (saved.pid !== process.pid || !saved.token) violations.push(at)
    } catch { violations.push(at) }
  }
  interleave.phase = async (_path, at) => look(at)
  interleave.rename = () => look('rename')
  expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
  expect(violations).toEqual([])
})

// #5835: a release that deleted its owner file, then its folder, killed in between left a folder with no owner, which
// the next core waited 5 s for, past its 2 s busy bound, and went to safe mode.
it.each([['its own', 0], ["a dead owner's", 2_147_483_647]] as const)('%s lock, released, is never there without its owner', async (_label, dead) => {
  if (dead) { mkdirSync(lock, { mode: 0o700 }); publish('dead-owner', dead) }
  const violations: string[] = []
  interleave.remove = path => { if (existsSync(lock) && !existsSync(owner)) violations.push(basename(path)) }
  expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
  expect(violations).toEqual([])
  expect(lockEntries()).toEqual([])
})

describe('a release renames the lock aside, then removes that folder', () => {
  // Windows refuses a rename or a removal while another process holds a file in the folder (a reader, an antivirus).
  const refusal = (code: string) => Object.assign(new Error('held'), { code })
  /** Whether [path] is this process's folder of a lock's shape, or a file in one. */
  const movedAt = (path: string) => [path, dirname(path)].some(folder => dirname(folder) === directory
    && basename(folder).startsWith(`registry.json.lock.${process.pid}.`) && folder.endsWith('.tmp'))
  /** An older build's lock: a folder its writer made, never filled, 10 s ago. */
  const ownerless = () => {
    mkdirSync(lock, { mode: 0o700 })
    const old = new Date(Date.now() - 10_000)
    utimesSync(lock, old, old)
  }
  let warn: MockInstance<typeof console.warn>
  // A slow acquire is also logged, as a slow lock phase, at most once a minute: that line is not the release's.
  const lines = () => warn.mock.calls.map(([line]) => String(line)).filter(line => !line.startsWith('[registry] slow persistence'))
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('a release refused a rename for a moment renames the lock on a later try', async () => {
    let moves = 0
    interleave.rename = from => { if (from === lock && ++moves < 3) throw refusal('EBUSY') }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(moves).toBe(3)
    expect(lines()).toEqual([])
    expect(lockEntries()).toEqual([])
  })

  it.each([['its own lock', false], ["an older build's ownerless lock", true]] as const)(
    '%s, every rename refused, is released in place, said once per release', async (_label, older) => {
      if (older) ownerless()
      let moves = 0
      interleave.rename = from => { if (from === lock) { moves++; throw refusal('EPERM') } }
      expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
      // The ownerless lock is released twice: by the takeover, then by the writer's own release.
      if (!older) expect(moves).toBe(RENAME_TRIES)
      expect(lines()).toEqual(Array(older ? 2 : 1).fill('[registry] lock move refused; released in place · EPERM'))
      expect(lockEntries()).toEqual([])
    })

  // The release of a write that failed on its deadline runs past it, as that write's cleanup: it does not wait.
  it('a release past its deadline that is refused a rename releases the lock in place at once', async () => {
    const limit = deadline()
    let moves = 0
    interleave.rename = from => { if (from === lock) { moves++; throw refusal('EPERM') } }
    expect(await registryFileLock(directory, limit, async () => {
      vi.spyOn(performance, 'now').mockReturnValue(limit.expires)
      return 'held'
    })).toBe('held')
    expect(moves).toBe(1)
    expect(lines()).toEqual(['[registry] lock move refused; released in place · EPERM'])
    expect(lockEntries()).toEqual([])
  })

  // The in-place release deletes the owner file before it looks at the folder again: a yield after the last refused
  // move let a lock published meanwhile lose its owner file, and be left there without it.
  it('a release refused its last move removes the lock in place with no yield since its look', async () => {
    const limit = deadline()
    interleave.rename = from => { if (from === lock) { queueMicrotask(replace); throw refusal('EPERM') } }
    expect(await registryFileLock(directory, limit, async () => {
      vi.spyOn(performance, 'now').mockReturnValue(limit.expires)
      return 'held'
    })).toBe('held')
    expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('replacement-owner')
  })

  // Two writers take over the same dead lock: the one that renames it second finds it gone. This takeover runs outside
  // any catch, so an error there would fail the write.
  it("an older build's lock that is gone before the release renames it is no error, and the writer takes the lock", async () => {
    ownerless()
    let gone = false
    interleave.rename = from => { if (from === lock && !gone) { gone = true; rmSync(lock, { recursive: true }) } }
    expect(await registryFileLock(directory, deadline(), async () => 'taken')).toBe('taken')
    expect(gone).toBe(true)
    expect(lines()).toEqual([])
    expect(lockEntries()).toEqual([])
  })

  // Between the release's last look and its move, another writer freed the lock and published its own: a move by name
  // took that live writer's lock, which then failed its write as "ownership changed" (a core's first write: safe mode).
  it('a lock replaced just before the release renames it stays, whole, with its owner', async () => {
    let replaced = false
    interleave.rename = from => { if (from === lock && !replaced) { replaced = true; replace() } }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(replaced).toBe(true)
    expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('replacement-owner')
    expect(lines()).toEqual([])
    expect(lockEntries()).toEqual(['registry.json.lock'])
  })

  it.each([["a dead owner's lock", true], ["an older build's ownerless lock", false]] as const)(
    '%s another writer took over just before the move is left to that writer', async (_label, dead) => {
      if (dead) { mkdirSync(lock, { mode: 0o700 }); publish('dead-owner', 2_147_483_647) } else ownerless()
      let replaced = false
      interleave.rename = from => { if (from === lock && !replaced) { replaced = true; replace() } }
      const apply = vi.fn(async () => {})
      expect(await registryFileLock(directory, deadline(300), apply).catch(error => error)).toBeInstanceOf(Error)
      expect(replaced).toBe(true)
      expect(apply).not.toHaveBeenCalled()
      expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('replacement-owner')
      expect(lockEntries()).toEqual(['registry.json.lock'])
    })

  // An older build publishes its lock as an empty folder, then writes its owner: one made in that gap has no owner yet,
  // and is new, so it goes back to its writer too.
  it("an older build's lock made just before the move, its owner not yet written, is left to that writer", async () => {
    ownerless()
    let replaced = false
    interleave.rename = from => {
      if (from === lock && !replaced) { replaced = true; rmSync(lock, { recursive: true }); mkdirSync(lock, { mode: 0o700 }) }
    }
    const apply = vi.fn(async () => {})
    expect(await registryFileLock(directory, deadline(300), apply).catch(error => error)).toBeInstanceOf(Error)
    expect(replaced).toBe(true)
    expect(apply).not.toHaveBeenCalled()
    expect(lockEntries()).toEqual(['registry.json.lock'])
    expect(readdirSync(lock)).toEqual([])
  })

  // Windows on FAT can give a file renamed to a longer name another file id, so the folder moved is told by its owner.
  it('a lock its move gives another file id, as FAT does, is released', async () => {
    interleave.statSync = (path, value) => movedAt(path) ? withIno(value, LARGE_INO) : value
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(lines()).toEqual([])
    expect(lockEntries()).toEqual([])
  })

  it('a lock moved aside by that race that cannot go back, a third lock being there, is named once', async () => {
    let replaced = false
    interleave.rename = (from, to) => {
      if (from === lock && !replaced) { replaced = true; replace() }
      else if (replaced && to === lock) { mkdirSync(lock, { mode: 0o700 }); publish('third-owner') }
    }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(lines()).toEqual([expect.stringMatching(/^\[registry\] another writer's lock left aside · (ENOTEMPTY|EEXIST|EPERM)$/)])
    expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('third-owner')
    expect(lockEntries()).toEqual(expect.arrayContaining(['registry.json.lock']))
    expect(lockEntries()).toHaveLength(2)
  })

  it('a renamed lock that Windows holds for a moment is removed on a later try', async () => {
    let refusals = 0
    interleave.remove = path => { if (movedAt(path) && basename(path) === 'owner.json' && ++refusals < 3) throw refusal('EBUSY') }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(refusals).toBe(3)
    expect(lines()).toEqual([])
    expect(lockEntries()).toEqual([])
  })

  it('a renamed lock still held after every try is left behind, named once without its path', async () => {
    let refusals = 0
    interleave.remove = path => { if (movedAt(path) && basename(path) === 'owner.json') { refusals++; throw refusal('EBUSY') } }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(refusals).toBe(RENAME_TRIES)
    expect(lines()).toEqual(['[registry] lock folder left behind · EBUSY'])
    expect(existsSync(lock)).toBe(false)
    expect(lockEntries()).toEqual([expect.stringMatching(/^registry\.json\.lock\.\d+\..+\.tmp$/)])
  })

  it('a rename that fails for another reason is reported, and the lock stays with its owner', async () => {
    interleave.rename = from => { if (from === lock) throw refusal('EIO') }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(lines()).toEqual(['[registry] lock cleanup refused an unsafe owner · EIO'])
    expect(existsSync(owner)).toBe(true)
    expect(lockEntries()).toEqual(['registry.json.lock'])
  })
})

it('a writer stopped while it takes the lock does not hold it', async () => {
  const stopped = deferred(), resume = deferred()
  let opened = false, expired = false
  interleave.phase = async (path, at) => {
    if (at !== 'open' || basename(path) !== 'owner.json' || opened) return
    opened = true
    stopped.resolve(); await resume.promise
  }
  const first = registryFileLock(directory, { expires: performance.now() + 5_000,
    check: () => { if (expired) throw new Error('fixture deadline') } }, async () => 'first').catch(error => error)
  await stopped.promise
  const apply = vi.fn(async () => 'second')
  try { expect(await registryFileLock(directory, deadline(), apply)).toBe('second') }
  finally { expired = true; resume.resolve() }
  expect(apply).toHaveBeenCalledOnce()
  expect(await first).toBeInstanceOf(Error)
  expect(lockEntries()).toEqual([])
})

it('a setup that fails leaves no lock and no temporary folder', async () => {
  interleave.phase = async (path, at) => {
    if (at === 'write' && basename(path) === 'owner.json') throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
  }
  const apply = vi.fn(async () => {})
  await expect(registryFileLock(directory, deadline(), apply)).rejects.toMatchObject({ code: 'ENOSPC' })
  expect(apply).not.toHaveBeenCalled()
  expect(lockEntries()).toEqual([])
})

it('a publish refused for a moment with no lock there is tried again', async () => {
  let renames = 0
  interleave.rename = (_from, to) => {
    if (to === lock && !renames++) throw Object.assign(new Error('held by a scanner'), { code: 'EPERM' })
  }
  const apply = vi.fn(async () => { expect(lockEntries()).toEqual(['registry.json.lock']) })
  await registryFileLock(directory, deadline(), apply)
  expect(renames).toBe(2)
  expect(apply).toHaveBeenCalledOnce()
  expect(lockEntries()).toEqual([])
})

it('a wait for a held lock builds its owner once, not once a turn', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('held')
  let turns = 0, built = 0, synced = 0
  interleave.phase = async (path, at) => {
    if (!temporaryAt(path, at)) return
    if (at === 'mkdir') built++
    if (at === 'sync') synced++
  }
  interleave.stat = async (path, value) => {
    // Each busy turn looks at the lock once; its holder lets go five turns in.
    if (path === lock && ++turns === 5) rmSync(lock, { recursive: true })
    return value
  }
  expect(await registryFileLock(directory, deadline(), async () => 'taken')).toBe('taken')
  expect(turns).toBeGreaterThanOrEqual(5)
  expect({ built, synced }).toEqual({ built: 1, synced: 1 })
  expect(lockEntries()).toEqual([])
})

// Windows refuses a folder renamed onto any folder, so an older build's folder there is waited for like any lock.
it.skipIf(process.platform === 'win32')('an older build\'s folder made between the look and the publish is replaced, so its owner create fails', async () => {
  let raced = false
  interleave.rename = (_from, to) => {
    if (to === lock && !raced) { raced = true; mkdirSync(lock, { mode: 0o700 }) }
  }
  await registryFileLock(directory, deadline(), async checkOwner => {
    checkOwner()
    let refused: unknown
    try { closeSync(openSync(owner, 'wx', 0o600)) } catch (error) { refused = (error as NodeJS.ErrnoException).code }
    expect(refused).toBe('EEXIST')
  })
  expect(raced).toBe(true)
})

// Windows throws EBUSY or EPERM removing a temporary it still holds: thrown from the write's error path, that replaced
// the error that failed the write (removeQuietly, lib/removePath.ts). The temporary is left behind instead.
describe('an image whose temporary Windows still holds', () => {
  const file = () => join(directory, 'registry.json')
  const imageTemporary = (path: string) => dirname(path) === directory && basename(path).startsWith(`registry.json.${process.pid}.`)
    && path.endsWith('.tmp')
  const temporaries = () => readdirSync(directory).filter(name => imageTemporary(join(directory, name)))
  const refused = () => Object.assign(new Error('refused'), { code: 'EACCES' })
  beforeEach(() => {
    interleave.remove = path => { if (imageTemporary(path)) throw Object.assign(new Error('held'), { code: 'EBUSY' }) }
  })

  it('a preparation that fails rejects with its own error', async () => {
    interleave.phase = async (path, at) => { if (at === 'write' && imageTemporary(path)) throw refused() }
    await expect(prepareRegistryImage(file(), '[]', deadline())).rejects.toMatchObject({ code: 'EACCES' })
    expect(temporaries()).toHaveLength(1)
  })

  it('a discard after a refused publish leaves the publish\'s error the one thrown', async () => {
    const prepared = await prepareRegistryImage(file(), '[]', deadline())
    // Not one Windows answers for a moment, which a publish there is asked again after.
    interleave.rename = from => { if (imageTemporary(from)) throw Object.assign(new Error('refused'), { code: 'EIO' }) }
    // As registry.ts saves: a failed publish discards the image, then throws what failed it.
    const save = async () => { try { prepared.publish() } catch (error) { await prepared.discard(); throw error } }
    await expect(save()).rejects.toMatchObject({ code: 'EIO' })
    expect(temporaries()).toHaveLength(1)
  })
})

describe('a rename over the registry that is refused (#6500)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const on = (value: NodeJS.Platform) => { Object.defineProperty(process, 'platform', { ...platform, value }) }
  let file: string, renames: number
  const refuse = (code: string) => {
    interleave.rename = (_from, to) => { if (to === file) { renames++; throw Object.assign(new Error('held'), { code }) } }
  }
  beforeEach(() => { file = join(directory, 'registry.json'); renames = 0 })
  afterEach(() => { Object.defineProperty(process, 'platform', platform) })

  it('on Windows asks for another try only while one can end before the deadline, then throws the refusal', async () => {
    const limit = deadline(), prepared = await prepareRegistryImage(file, '[]', limit)
    refuse('EPERM')
    on('win32')
    expect(prepared.publish()).toBe(false)
    vi.spyOn(performance, 'now').mockReturnValue(limit.expires - RENAME_WAIT_MS)
    expect(() => prepared.publish()).toThrow(expect.objectContaining({ code: 'EPERM' }))
    expect(renames).toBe(2)
  })

  const temporaries = () => readdirSync(directory).filter(name => name.endsWith('.tmp'))

  it('renames the newest image, written again only when it differs, the older one gone', async () => {
    const prepared = await prepareRegistryImage(file, '[1]', deadline())
    let written = 0
    interleave.phase = async (_path, at) => { if (at === 'write') written++ }
    await prepared.rewrite('[1]')
    expect(written).toBe(0)
    await prepared.rewrite('[2]')
    expect(written).toBe(1)
    expect(temporaries()).toHaveLength(1)
    expect(prepared.publish()).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('[2]')
    expect(temporaries()).toEqual([])
  })

  it('has one count of tries however often its image is written again', async () => {
    // Ten flushed images: how fast this machine's disk is never ends them.
    const prepared = await prepareRegistryImage(file, '[0]', deadline(Infinity))
    refuse('EPERM')
    on('win32')
    for (let tried = 1; tried < RENAME_TRIES; tried++) {
      expect(prepared.publish()).toBe(false)
      // Windows' folder checks are not this test's.
      on(platform.value)
      await prepared.rewrite(`[${tried}]`)
      on('win32')
    }
    expect(() => prepared.publish()).toThrow(expect.objectContaining({ code: 'EPERM' }))
    expect(renames).toBe(RENAME_TRIES)
  })

  it('an image that cannot be written again fails by its own error, and none is left behind', async () => {
    const prepared = await prepareRegistryImage(file, '[1]', deadline())
    interleave.phase = async (_path, at) => { if (at === 'write') throw Object.assign(new Error('full'), { code: 'ENOSPC' }) }
    await expect(prepared.rewrite('[2]')).rejects.toMatchObject({ code: 'ENOSPC' })
    await prepared.discard()
    expect(temporaries()).toEqual([])
  })

  it.each([['darwin', 'EPERM'], ['linux', 'EBUSY'], ['win32', 'EIO']] as const)('on %s a refusal with %s is final', async (platform, code) => {
    const prepared = await prepareRegistryImage(file, '[]', deadline())
    refuse(code)
    on(platform)
    expect(() => prepared.publish()).toThrow(expect.objectContaining({ code }))
    expect(renames).toBe(1)
  })
})
