import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { failedNode, nodeMigration, nodePin } from './nodeMigration.js'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { createHash } from 'crypto'
import { createServer, type AddressInfo } from 'net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DOWNLOAD_LIMITS, DigestMismatchError, MANIFEST_LIMITS, REFUSED_RETRY_MAX_MS, RUNTIME_DOWNLOAD_LIMITS, TransferStalledError, canary, confirm, downloadBuild, downloadVerified,
  fetchManifest, isLocalDevBuild, msUntilSlot, putNodeBack, rejectedVersions, restore as restoreOn, retireCliVersions, runCanary, semverGt,
  settleRolledBack as settleRolledBackOn, shouldAutoUpdate, stage as stageOn, startSelfUpdater as startSelfUpdaterOn, unjudgedUpdate, type UpdateEntry,
} from './selfUpdate.js'
import { env } from '../config/env.js'
import { managedNodePath, nodeVersionOf } from './nodeRuntime.js'
import { placeNode } from '../testing/placeNode.js'
import { SpawnLockBusyError } from './daemonSpawnLock.js'
import { PTY_PROTOCOL } from './ptyHost/protocol.js'
import { versionsOnDisk } from './windows/cliVersions.js'
import { directorySyncSupported } from './secureState.js'

// Pass-through, recording each path opened for writing, each rename's target and each flush (of a file or a folder). A
// write under `refuse` fails, as on a full disk.
// `failRead`: reads of a path ending so fail (EIO), after `goodReads` more of them succeed.
const disk = vi.hoisted(() => ({ events: [] as string[], refuse: '', failRead: '', goodReads: 0 }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  const writing = (target: unknown): void => {
    disk.events.push(`write ${String(target)}`)
    if (disk.refuse && String(target).startsWith(disk.refuse)) throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
  }
  const forWriting = (flags: unknown): boolean => typeof flags === 'number'
    ? (flags & (actual.constants.O_WRONLY | actual.constants.O_RDWR)) !== 0
    : typeof flags === 'string' && /[wa+]/.test(flags)
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { if (forWriting(args[1])) writing(args[0]); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { if (typeof args[0] !== 'number') writing(args[0]); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
    fsyncSync: (fd: number) => { disk.events.push(actual.fstatSync(fd).isDirectory() ? 'flush folder' : 'flush file'); return actual.fsyncSync(fd) },
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (disk.failRead && String(args[0]).endsWith(disk.failRead) && disk.goodReads-- <= 0) throw Object.assign(new Error('EIO: fixture'), { code: 'EIO' })
      return actual.readFileSync(...args)
    }) as typeof actual.readFileSync,
  }
})
afterEach(() => { disk.events = []; disk.refuse = ''; disk.failRead = ''; disk.goodReads = 0 })

// The pointer file's writer (B1), with a switch to make it fail.
const pointer = vi.hoisted(() => ({ fail: false }))
vi.mock('./windows/installLayout.js', async (real) => {
  const actual = await real<typeof import('./windows/installLayout.js')>()
  return { ...actual, writePointer: (...args: Parameters<typeof actual.writePointer>) => { if (pointer.fail) throw new Error('EPERM'); actual.writePointer(...args) } }
})

// The cases below that pass no platform are about the macOS and Linux layout (files swapped in place, `.prev`
// backups). Left to the default, `process.platform`, they took the Windows version-folder path when the suite
// ran on Windows; pinned here, they test the same layout on every host. The Windows cases pass 'win32'.
const stage = (
  dir: string, cliBuf: Buffer, notifyBuf: Buffer, version?: string, platform: NodeJS.Platform = 'darwin', previousNode: string | null = null,
  inboxBuf: Buffer | null = null,
): void => stageOn(dir, cliBuf, notifyBuf, version, platform, previousNode, inboxBuf)
const restore = (dir: string, platform: NodeJS.Platform = 'darwin'): string | null => restoreOn(dir, platform)
const settleRolledBack = (dir: string, platform: NodeJS.Platform = 'darwin'): string | null => settleRolledBackOn(dir, platform)
const startSelfUpdater = (opts: Parameters<typeof startSelfUpdaterOn>[0]): ReturnType<typeof startSelfUpdaterOn> =>
  startSelfUpdaterOn({ platform: 'darwin', ...opts })

let dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'machine-adapter-self-update-'))
  dirs.push(dir)
  return dir
}

describe('selfUpdate packaging', () => {
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  it('canary runs installed cli.js as ESM', async () => {
    const dir = tempDir()
    const cli = Buffer.from('#!/usr/bin/env node\nimport { createRequire } from "module";\nconsole.log(createRequire(import.meta.url) ? "1.2.3" : "nope")\n')

    expect(await canary(cli, dir)).toBe(true)
  })

  it('stages the module package metadata next to cli.js', () => {
    const dir = tempDir()

    stage(dir, Buffer.from('console.log("cli")\n'), Buffer.from('console.log("notify")\n'))

    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toEqual({ type: 'module' })
  })
})

describe('shouldAutoUpdate', () => {
  it('recognises the labels install-cli.sh and version.ts produce', () => {
    expect(isLocalDevBuild('0.1.56-dev.a1b2c3d')).toBe(true)
    expect(isLocalDevBuild('0.1.56-dev.a1b2c3d.dirty')).toBe(true)
    expect(isLocalDevBuild('0.0.0-dev')).toBe(true)
    expect(isLocalDevBuild('0.1.56')).toBe(false)
    expect(isLocalDevBuild('0.1.56-rc.1')).toBe(false)
    expect(isLocalDevBuild('')).toBe(false)
  })

  it('never overwrites a local build, however far ahead the release is', () => {
    // The regression this exists for: a build labelled with the core it was made level with, then
    // silently replaced mid-session by the very next release.
    expect(semverGt('0.1.57', '0.1.56-dev.a1b2c3d')).toBe(true)
    expect(shouldAutoUpdate('0.1.57', '0.1.56-dev.a1b2c3d')).toBe(false)
    expect(shouldAutoUpdate('9.9.9', '0.1.56-dev.a1b2c3d.dirty')).toBe(false)
  })

  it('leaves a released install on the release train', () => {
    expect(shouldAutoUpdate('0.1.57', '0.1.56')).toBe(true)
    expect(shouldAutoUpdate('0.1.56', '0.1.56')).toBe(false)
    expect(shouldAutoUpdate('0.1.55', '0.1.56')).toBe(false)
  })
})

describe('msUntilSlot', () => {
  const MIN = 60_000
  const at = (second: number, ms = 0) => second * 1000 + ms // some minute boundary + offset

  it('lands on the slot second of the current minute when it is still ahead', () => {
    expect(msUntilSlot(at(10), 45, MIN)).toBe(35_000)
    expect(msUntilSlot(at(44, 999), 45, MIN)).toBe(1)
  })

  it('waits for the next minute once the slot has passed — including exactly on it', () => {
    expect(msUntilSlot(at(45), 45, MIN)).toBe(MIN)
    expect(msUntilSlot(at(50), 45, MIN)).toBe(55_000)
  })

  it('folds the slot into a shorter interval that still divides a minute', () => {
    // 30s interval: slot :45 is 15s past each boundary.
    expect(msUntilSlot(at(0), 45, 30_000)).toBe(15_000)
    expect(msUntilSlot(at(20), 45, 30_000)).toBe(25_000)
  })

  it('is the plain interval without a slot, or with one that cannot align to the clock', () => {
    expect(msUntilSlot(at(10), undefined, MIN)).toBe(MIN)
    expect(msUntilSlot(at(10), -1, MIN)).toBe(MIN)
    expect(msUntilSlot(at(10), 45, 7_000)).toBe(7_000) // 7s does not divide a minute
  })
})

describe('startSelfUpdater', () => {
  const cliSource = Buffer.from('#!/usr/bin/env node\nimport { createRequire } from "module";\nconsole.log(createRequire(import.meta.url) ? "9.9.9" : "nope")\n')
  const notifySource = Buffer.from('export {}\n')
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

  afterEach(() => {
    vi.unstubAllGlobals()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  function serveUpdate(): void {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://updates.test/metadata.json') {
        return new Response(JSON.stringify({
          adapter: {
            version: '9.9.9',
            cli: { url: 'https://updates.test/cli.js', sha256: sha(cliSource) },
            notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notifySource) },
          },
        }))
      }
      if (url === 'https://updates.test/cli.js') return new Response(cliSource)
      if (url === 'https://updates.test/notify.mjs') return new Response(notifySource)
      return new Response('', { status: 404 })
    })
  }

  // #6367: while a voice message is open the checked build is kept, and nothing on disk changes.
  it('keeps the checked build while holdStage holds it, asked last and under the lock, then stages it without a second download', async () => {
    serveUpdate()
    const served = vi.fn(globalThis.fetch)
    vi.stubGlobal('fetch', served)
    const dir = tempDir()
    const events: string[] = []
    let held = 3
    const staged = new Promise<void>((resolve) => {
      const poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
        withLock: async (fn) => { events.push('lock'); try { return await fn() } finally { events.push('unlock') } },
        holdStage: (version) => {
          events.push(`hold? ${version}`)
          expect(existsSync(join(dir, 'cli.js'))).toBe(false)
          return held-- > 0
        },
        beforeStage: async () => { events.push('host'); return null },
        onStaged: (version) => { events.push(`staged ${version}`); poller.stop(); resolve() },
      })
    })
    await staged
    await vi.waitFor(() => expect(events.at(-1)).toBe('unlock'))
    expect(events).toEqual([...Array(3).fill(['lock', 'hold? 9.9.9', 'unlock']).flat(), 'lock', 'hold? 9.9.9', 'host', 'staged 9.9.9', 'unlock'])
    expect(served.mock.calls.filter(([url]) => String(url).endsWith('/cli.js'))).toHaveLength(1)
  })

  it('swaps the bytes and awaits onStaged inside ONE withLock section', async () => {
    serveUpdate()
    const dir = tempDir()
    const events: string[] = []
    let stagedResolve: () => void = () => {}
    const stagedDone = new Promise<void>((r) => { stagedResolve = r })
    const poller = startSelfUpdater({
      currentVersion: '1.0.0',
      url: 'https://updates.test/metadata.json',
      key: 'adapter',
      dir,
      intervalMs: 20, // no tick on start any more — the first one is a short interval away
      withLock: async (fn) => {
        events.push('lock')
        try { return await fn() } finally { events.push('unlock') }
      },
      onStaged: async (v) => {
        events.push(`staged:${v}`)
        expect(readFileSync(join(dir, 'cli.js'))).toEqual(cliSource) // swapped BEFORE the handoff runs
        await new Promise((r) => setTimeout(r, 30)) // the handoff takes time…
        events.push('handoff-done')
        stagedResolve()
      },
    })
    await stagedDone
    await new Promise((r) => setTimeout(r, 10))
    poller.stop()
    expect(events).toEqual(['lock', 'staged:9.9.9', 'handoff-done', 'unlock'])
  })

  it('beforeStage runs under the lock before stage, and its version reaches onStaged', async () => {
    serveUpdate()
    const dir = tempDir()
    const events: string[] = []
    let locked = false
    const staged: Array<[string, string | null]> = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      withLock: async (fn) => { locked = true; try { return await fn() } finally { locked = false } },
      // The terminal host goes first, in the same lock hold: the CLI is not on disk yet.
      beforeStage: async () => { events.push(`before ${locked ? 'locked' : 'unlocked'} ${existsSync(join(dir, 'cli.js')) ? 'staged' : 'unstaged'}`); return { version: '0.11.0', protocol: 2 } },
      onStaged: (version, ptyVersion) => { staged.push([version, ptyVersion]) },
    })
    await vi.waitFor(() => expect(staged).toEqual([['9.9.9', '0.11.0']]), { timeout: 5_000 })
    poller.stop()
    expect(events).toEqual(['before locked unstaged'])
    // Without one, the second argument is null.
    serveUpdate()
    const other = tempDir()
    const alone: Array<[string, string | null]> = []
    const plain = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: other, intervalMs: 20,
      onStaged: (version, ptyVersion) => { alone.push([version, ptyVersion]) },
    })
    await vi.waitFor(() => expect(alone).toEqual([['9.9.9', null]]), { timeout: 5_000 })
    plain.stop()
  })

  it('stopped while a check is under way, swaps nothing and hands nothing over', async () => {
    // A daemon shutting down (`harness stop`, a sign-out) while the updater waits on a download or a
    // canary. Here the canary: the build answers after a moment, and the stop lands before it does.
    const slow = Buffer.from('setTimeout(() => console.log("9.9.9"), 400)\n')
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://updates.test/metadata.json') {
        return new Response(JSON.stringify({ adapter: { version: '9.9.9', cli: { url: 'https://updates.test/cli.js', sha256: sha(slow) }, notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notifySource) } } }))
      }
      if (url === 'https://updates.test/cli.js') return new Response(slow)
      if (url === 'https://updates.test/notify.mjs') return new Response(notifySource)
      return new Response('', { status: 404 })
    })
    const dir = tempDir()
    const staged: string[] = []
    const canarying = () => readdirSync(dir).some((name) => name.startsWith('.canary-'))
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      onStaged: (version) => { staged.push(version) },
    })
    await vi.waitFor(() => expect(canarying()).toBe(true), { timeout: 5_000 })
    poller.stop()
    await vi.waitFor(() => expect(canarying()).toBe(false), { timeout: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(staged).toEqual([])
    expect(existsSync(join(dir, 'cli.js'))).toBe(false)
  })

  it('under a master that would roll both back, waits for the build on probation to be kept before staging a newer one', async () => {
    // v0.3.58's master rolls back on any exit of a core on probation, the one for a newer build included.
    serveUpdate()
    const dir = tempDir()
    const running = Buffer.from('console.log("1.5.0")\n')
    writeFileSync(join(dir, 'cli.js'), running)
    writeFileSync(join(dir, 'update-pending.json'), JSON.stringify({ version: '1.5.0', sha256: sha(running), at: 1 }))
    const staged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const poller = startSelfUpdater({
      currentVersion: '1.5.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      stageWhileJudged: false, onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[update] 9.9.9 is ready — waiting for this build to be kept before staging it'), { timeout: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(staged).toEqual([])
      expect(readFileSync(join(dir, 'cli.js'))).toEqual(running)
      expect(log.mock.calls.filter(([line]) => String(line).includes('waiting for this build to be kept'))).toHaveLength(1)
      // Its master keeps it (the pending note goes): the newer build is staged at the next check.
      rmSync(join(dir, 'update-pending.json'))
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
    } finally {
      poller.stop()
      log.mockRestore()
    }
  })

  it('is already stopped when onStaged runs — a handler that defers loses the updater for good', async () => {
    // `done = true` and `stop()` happen BEFORE `onStaged`, so a handler that returns without handing
    // the machine over leaves no timer and no way back. This is why the updater's process, once it has
    // staged, exits to be started again as the new build (services/updaterProcess.ts).
    // The updater's clock is a fake one: the test waits for the stage as long as the real canary takes (vi.waitFor's 1 s
    // gave up first on a loaded Mac), and six intervals then pass for certain, not as many as 120 ms of a busy loop allow.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      serveUpdate()
      const dir = tempDir()
      let staged = 0
      let handedOver: () => void = () => {}
      const stagedOnce = new Promise<void>((resolve) => { handedOver = resolve })
      let checks = 0
      const counted = globalThis.fetch as typeof fetch
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        if (String(args[0]).endsWith('metadata.json')) checks++
        return counted(...args)
      })
      const poller = startSelfUpdater({
        currentVersion: '1.0.0',
        url: 'https://updates.test/metadata.json',
        key: 'adapter',
        dir,
        intervalMs: 20,
        onStaged: () => { staged++; handedOver() },   // deliberately does NOT exit or restart
      })
      await vi.advanceTimersByTimeAsync(20) // the first check
      await stagedOnce
      const after = checks
      await vi.advanceTimersByTimeAsync(6 * 20)
      poller.stop()
      expect(staged).toBe(1)
      expect(checks, 'the poller never ticks again once a staged build has been handed over').toBe(after)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not check on start; the first check lands on the slot, the next on the following one', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-09-15T10:00:10.000Z'))
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ adapter: { version: '1.0.0' } })))
      vi.stubGlobal('fetch', fetchMock)
      const poller = startSelfUpdater({
        currentVersion: '1.0.0',
        url: 'https://updates.test/metadata.json',
        key: 'adapter',
        dir: tempDir(),
        intervalMs: 60_000,
        slotSecond: 45,
        onStaged: () => {},
      })
      await vi.advanceTimersByTimeAsync(34_000)
      expect(fetchMock).not.toHaveBeenCalled() // :44 — not yet
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetchMock).toHaveBeenCalledTimes(1) // :45
      await vi.advanceTimersByTimeAsync(59_000)
      expect(fetchMock).toHaveBeenCalledTimes(1) // :44 of the next minute
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetchMock).toHaveBeenCalledTimes(2) // :45 again
      poller.stop()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the schedule alive when a check is still running as the next slot arrives', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-09-15T10:00:44.000Z'))
      // The first manifest fetch outlasts the interval (a slow link, inside the manifest's own limits);
      // later ones answer at once.
      let release: () => void = () => {}
      const stalled = new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify({ adapter: { version: '1.0.0' } }))) })
      const fetchMock = vi.fn()
        .mockImplementationOnce(() => stalled)
        .mockImplementation(async () => new Response(JSON.stringify({ adapter: { version: '1.0.0' } })))
      vi.stubGlobal('fetch', fetchMock)
      const poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(),
        intervalMs: 20_000, slotSecond: 45, onStaged: () => {},
      })
      await vi.advanceTimersByTimeAsync(1_000) // :45 — the slow check starts
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(20_000) // :05 — skipped, still checking
      expect(fetchMock).toHaveBeenCalledTimes(1)
      release()
      await vi.advanceTimersByTimeAsync(20_000) // :25 — the chain is still booked
      expect(fetchMock).toHaveBeenCalledTimes(2)
      poller.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases the lock when onStaged throws', async () => {
    serveUpdate()
    const dir = tempDir()
    const events: string[] = []
    let sawThrow: () => void = () => {}
    const thrown = new Promise<void>((r) => { sawThrow = r })
    const poller = startSelfUpdater({
      currentVersion: '1.0.0',
      url: 'https://updates.test/metadata.json',
      key: 'adapter',
      dir,
      intervalMs: 20, // no tick on start any more — the first one is a short interval away
      withLock: async (fn) => {
        events.push('lock')
        try { return await fn() } finally { events.push('unlock'); sawThrow() }
      },
      onStaged: async () => { throw new Error('teardown I/O fault') },
    })
    await thrown
    poller.stop()
    expect(events).toEqual(['lock', 'unlock'])
  })
})

describe('a rolled-back version', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  it('is remembered when the update is rolled back, and forgotten when one is kept', () => {
    const dir = tempDir()
    stage(dir, Buffer.from('v1'), Buffer.from('n1'))
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    expect(JSON.parse(readFileSync(join(dir, 'update-pending.json'), 'utf8'))).toMatchObject({ version: '2.0.0' })
    restore(dir)
    expect(readFileSync(join(dir, 'cli.js'), 'utf8')).toBe('v1')
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    expect(existsSync(join(dir, 'update-pending.json'))).toBe(false)
    // Nothing pending: a rollback with nothing staged remembers nothing new.
    restore(dir)
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    // Installed on purpose and kept: no longer rejected.
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    confirm(dir)
    expect(rejectedVersions(dir)).toEqual([])
    expect(existsSync(join(dir, 'update-pending.json'))).toBe(false)
    stage(dir, Buffer.from('v3'), Buffer.from('n3'), '3.0.0')
    confirm(dir)
    expect(rejectedVersions(dir)).toEqual([])
  })

  // A read that failed read nothing: the versions rolled back before must not be written over as none.
  it('a kept version is taken off a list it read once, and a list it cannot read is not written', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'update-rejected.json'), JSON.stringify(['1.5.0', '2.0.0']))
    writeFileSync(join(dir, 'update-pending.json'), '{"version":"2.0.0","at":1}\n')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    disk.failRead = 'update-rejected.json'
    disk.goodReads = 1
    confirm(dir)
    disk.failRead = ''
    expect(rejectedVersions(dir)).toEqual(['1.5.0'])
    vi.restoreAllMocks()
  })

  it('keeps the last ten, each once, and reads anything else as none', () => {
    const dir = tempDir()
    for (const version of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '3']) {
      stage(dir, Buffer.from('x'), Buffer.from('y'), version)
      restore(dir)
    }
    expect(rejectedVersions(dir)).toEqual(['2', '4', '5', '6', '7', '8', '9', '10', '11', '3'])
    writeFileSync(join(dir, 'update-rejected.json'), '{"not":"a list"}')
    expect(rejectedVersions(dir)).toEqual([])
    writeFileSync(join(dir, 'update-rejected.json'), '["1.0.0", 7, null]')
    expect(rejectedVersions(dir)).toEqual(['1.0.0'])
  })

  it('is never staged again by the background updater, which says so once and waits for a newer build', async () => {
    // A release says the version it is published as (scripts/upload-cli.sh checks it; so does the canary).
    const cli = Buffer.from('#!/usr/bin/env node\nconsole.log("9.9.10")\n')
    const notify = Buffer.from('export {}\n')
    const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
    let offered = '9.9.9'
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: offered,
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
    const dir = tempDir()
    writeFileSync(join(dir, 'update-rejected.json'), '["9.9.9"]')
    const logs: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    const staged: string[] = []
    try {
      const poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
        onStaged: (version) => { staged.push(version) },
      })
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(staged).toEqual([])
      expect(logs.filter((line) => line.includes('9.9.9 was rolled back on this machine'))).toHaveLength(1)
      offered = '9.9.10'
      for (let i = 0; i < 100 && !staged.length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
      poller.stop()
      expect(staged).toEqual(['9.9.10'])
      expect(JSON.parse(readFileSync(join(dir, 'update-pending.json'), 'utf8'))).toMatchObject({ version: '9.9.10' })
    } finally { log.mockRestore() }
  })
})

describe('the update records, written whole', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** v2 staged over v1, then rolled back: the rejected list is saved. */
  const rollBack = (dir: string): void => {
    stage(dir, Buffer.from('v1'), Buffer.from('n1'))
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    restore(dir)
  }

  it('the save goes through a temporary file renamed onto the target', () => {
    const dir = tempDir()
    const rejected = join(dir, 'update-rejected.json')
    disk.events = []
    rollBack(dir)
    expect(disk.events).toContain(`rename ${rejected}`)
    expect(disk.events).not.toContain(`write ${rejected}`)
  })

  it('a file at the old temporary name is left alone', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'update-rejected.json.tmp'), 'not this writer\'s')
    rollBack(dir)
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    expect(readFileSync(join(dir, 'update-rejected.json.tmp'), 'utf8')).toBe('not this writer\'s')
  })

  it('a torn update-rejected.json is set aside, not written over', () => {
    const dir = tempDir()
    const rejected = join(dir, 'update-rejected.json')
    writeFileSync(rejected, '[{"')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    rollBack(dir)
    expect(readFileSync(`${rejected}.unreadable`, 'utf8')).toBe('[{"')
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    expect(warn).toHaveBeenCalledWith('[state] update-rejected.json could not be read (not valid JSON); kept as update-rejected.json.unreadable, starting empty.')
  })

  // Read as none, a rollback would forget every version rolled back before, and the updater would offer them again.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an update-rejected.json this account cannot read is not written over', () => {
    const dir = tempDir()
    const rejected = join(dir, 'update-rejected.json')
    writeFileSync(rejected, '["1.5.0"]')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(rejected, 0o000)
    rollBack(dir)
    chmodSync(rejected, 0o600)
    expect(readFileSync(rejected, 'utf8')).toBe('["1.5.0"]')
  })
})

describe('the updater when things go wrong', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const notify = Buffer.from('export {}\n')
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  function serve(cli: Buffer, onDownload: () => void = () => {}): void {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      onDownload()
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
  }

  it('never calls an unreadable version newer', () => {
    expect(semverGt('soon', '1.0.0')).toBe(false)
    expect(semverGt('1.0.0', 'v-next')).toBe(false)
  })

  it('reads an unreachable manifest as none, and refuses a download that fails or does not match', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) return new Response('', { status: 503 })
      if (url.endsWith('/gone.js')) return new Response('', { status: 404 })
      return new Response('the wrong bytes')
    })
    expect(await fetchManifest('https://updates.test/metadata.json', 'adapter')).toBeNull()
    await expect(downloadVerified({ url: 'https://updates.test/gone.js', sha256: 'x' })).rejects.toThrow('HTTP 404')
    await expect(downloadVerified({ url: 'https://updates.test/cli.js', sha256: sha(Buffer.from('the right bytes')) }))
      .rejects.toThrow('sha256 mismatch')
  })

  it('fails the canary of a build that will not run, or that it cannot even write down', async () => {
    const broken = Buffer.from('#!/usr/bin/env node\nprocess.exit(3)\n')
    const dir = tempDir()
    expect(await canary(broken, dir)).toBe(false)
    expect(readdirSync(dir), 'the canary cleans up after itself').toEqual([])
    const file = join(dir, 'not-a-folder')
    writeFileSync(file, '')
    expect(await canary(Buffer.from('console.log(1)\n'), file)).toBe(false)
  })

  it('skips a build that fails its canary, says why, and stages nothing', async () => {
    serve(Buffer.from('#!/usr/bin/env node\nprocess.exit(3)\n'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = tempDir()
    const errors: string[] = []
    let poller: { stop(): void } | undefined
    // Stopped from the log line itself, so no later check is left running when the test ends.
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)); poller?.stop() })
    const staged: string[] = []
    poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
      onStaged: (version) => { staged.push(version) },
    })
    await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 5_000 })
    expect(errors[0]).toBe('[update] 9.9.9 failed its canary (exit 3) — not trying it again for 20 ms')
    expect(staged).toEqual([])
    expect(readdirSync(dir)).toEqual([])
  })

  it('a refused update names why in words and a kind', async () => {
    // A canary that never ran: the spawn's message names the interpreter's path, which is under the person's home.
    vi.resetModules()
    vi.doMock('./nodeRuntime.js', async (original) => ({ ...await original<typeof import('./nodeRuntime.js')>(), managedNodePath: () => '/Users/sentinel/node' }))
    try {
      const { startSelfUpdater: startWithoutNode } = await import('./selfUpdate.js')
      serve(Buffer.from('console.log("9.9.9")\n'))
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const errors: string[] = []
      let poller: { stop(): void } | undefined
      vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { errors.push(parts.map(String).join(' ')); poller?.stop() })
      poller = startWithoutNode({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10, onStaged: () => {},
      })
      await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 5_000 })
      expect(errors.join('\n')).not.toContain('sentinel')
      expect(errors[0]).toBe('[update] 9.9.9 failed its canary (ENOENT) — not trying it again for 20 ms')
    } finally {
      vi.doUnmock('./nodeRuntime.js')
      vi.resetModules()
    }
  })

  it('waits out a busy spawn lock with the build it already verified, and reports any other failure', async () => {
    let downloads = 0
    serve(Buffer.from('#!/usr/bin/env node\nconsole.log("9.9.9")\n'), () => { downloads++ })
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { logs.push(parts.join(' ')) })
    let attempts = 0
    const staged: string[] = []
    startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10,
      withLock: async (fn) => {
        attempts++
        if (attempts === 1) throw new SpawnLockBusyError(null)
        if (attempts === 2) throw new SpawnLockBusyError(null, 'not a lock this CLI made: /home/someone/.harness/spawn.lock — remove it by hand (EACCES)')
        if (attempts === 3) throw new SpawnLockBusyError({ pid: 4242, startMarker: 's', token: 't', purpose: 'update', since: Date.now() })
        if (attempts === 4) throw new Error('disk full')
        if (attempts === 5) throw 'lock folder vanished' // not an Error: still logged, still retried
        return fn()
      },
      onStaged: (version) => { staged.push(version) },
    })
    // Staging stops the updater for good, so nothing is left running.
    await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
    expect(downloads, 'downloaded once: later checks reuse the bytes already verified').toBe(2)
    const busy = logs.filter((line) => line.includes('is ready but the daemon spawn lock is'))
    expect(busy.slice(0, 2)).toEqual([
      '[update] 9.9.9 is ready but the daemon spawn lock is held by an unknown process — trying again next check',
      '[update] 9.9.9 is ready but the daemon spawn lock is not a lock this CLI made — remove it by hand — trying again next check',
    ])
    expect(busy[2]).toMatch(/^\[update\] 9\.9\.9 is ready but the daemon spawn lock is held \(being updated by pid 4242 for \d+s\) — trying again next check$/)
    expect(busy).toHaveLength(3)
    expect(logs.filter((line) => line.startsWith('[update] check failed'))).toEqual(['[update] check failed (will retry): Error', '[update] check failed (will retry): string'])
  })
})

describe('staging, all or nothing (e2e/updateHostile.e2e.ts)', () => {
  const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** An install holding v1, as the last build kept. */
  const installed = (): string => {
    const dir = tempDir()
    writeFileSync(join(dir, 'cli.js'), 'v1')
    writeFileSync(join(dir, 'notify.mjs'), 'n1')
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n')
    return dir
  }
  const files = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map((name) => {
    const path = join(dir, name)
    return [name, statSync(path).isDirectory() ? '<dir>' : readFileSync(path, 'utf8')]
  }))

  it('backs up with hard links, and notes the update with the sha256 of the cli.js it put in place', () => {
    const dir = installed()
    const before = statSync(join(dir, 'cli.js')).ino
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    expect(statSync(join(dir, 'cli.js.prev')).ino).toBe(before)
    expect(files(dir)).toEqual({
      'cli.js': 'v2', 'cli.js.prev': 'v1', 'notify.mjs': 'n2', 'notify.mjs.prev': 'n1', 'package.json': '{"type":"module"}\n',
      'update-pending.json': expect.stringContaining(`"sha256":"${sha('v2')}"`),
    })
  })

  it('leaves the install exactly as it was when a write fails, at any step', () => {
    for (const blocked of ['cli.js.tmp', 'notify.mjs.tmp', 'update-pending.json']) {
      const dir = installed()
      // The write fails there, as on a full disk.
      disk.refuse = join(dir, blocked)
      expect(() => stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0'), blocked).toThrow()
      disk.refuse = ''
      expect(files(dir), blocked).toEqual({ 'cli.js': 'v1', 'notify.mjs': 'n1', 'package.json': '{"type":"module"}\n' })
    }
  })

  it('fails over a folder at a backup\'s name and leaves it, with what is in it', () => {
    const dir = installed()
    mkdirSync(join(dir, 'cli.js.prev'))
    writeFileSync(join(dir, 'cli.js.prev', 'kept'), 'x')
    expect(() => stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')).toThrow()
    expect(files(dir)).toEqual({ 'cli.js': 'v1', 'cli.js.prev': '<dir>', 'notify.mjs': 'n1', 'package.json': '{"type":"module"}\n' })
    expect(readFileSync(join(dir, 'cli.js.prev', 'kept'), 'utf8')).toBe('x')
  })

  it('confirms by removing only a backup file: a folder at a backup\'s name is left, with what is in it', () => {
    const dir = installed()
    mkdirSync(join(dir, 'cli.js.prev'))
    writeFileSync(join(dir, 'cli.js.prev', 'kept'), 'x')
    confirm(dir)
    expect(readFileSync(join(dir, 'cli.js.prev', 'kept'), 'utf8')).toBe('x')
  })

  it('mends a package.json emptied by an earlier write, and leaves a sound one untouched', () => {
    const dir = installed()
    const sound = statSync(join(dir, 'package.json')).ino
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    expect(statSync(join(dir, 'package.json')).ino).toBe(sound)
    writeFileSync(join(dir, 'package.json'), '')
    confirm(dir)
    stage(dir, Buffer.from('v3'), Buffer.from('n3'), '3.0.0')
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe('{"type":"module"}\n')
  })

  it('copies the backup whole where the disk has no hard links', async () => {
    vi.resetModules()
    vi.doMock('fs', async (importOriginal) => ({ ...await importOriginal<typeof import('fs')>(), linkSync: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } }))
    try {
      const { stage: stageCopying } = await import('./selfUpdate.js')
      const dir = installed()
      const before = statSync(join(dir, 'cli.js')).ino
      stageCopying(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0', 'darwin')
      expect(readFileSync(join(dir, 'cli.js.prev'), 'utf8')).toBe('v1')
      expect(statSync(join(dir, 'cli.js.prev')).ino).not.toBe(before)
      expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      vi.doUnmock('fs')
      vi.resetModules()
    }
  })

  it('keeps the last build kept as the backup while the bundle is an update still being judged, so a rollback goes back to it', () => {
    const dir = installed()
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    // v2, on probation, stages v3 before it is kept.
    stage(dir, Buffer.from('v3'), Buffer.from('n3'), '3.0.0')
    expect(readFileSync(join(dir, 'cli.js.prev'), 'utf8')).toBe('v1')
    expect(readFileSync(join(dir, 'notify.mjs.prev'), 'utf8')).toBe('n1')
    restore(dir)
    expect(files(dir)).toEqual({ 'cli.js': 'v1', 'notify.mjs': 'n1', 'package.json': '{"type":"module"}\n', 'update-rejected.json': '["3.0.0"]\n' })
  })

  it('backs up the bundle on disk when it was kept, or when a pending note does not describe it', () => {
    const dir = installed()
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    confirm(dir)
    stage(dir, Buffer.from('v3'), Buffer.from('n3'), '3.0.0')
    expect(readFileSync(join(dir, 'cli.js.prev'), 'utf8')).toBe('v2')
    // A note from a stage before this one recorded what it put in place: it names no bundle.
    writeFileSync(join(dir, 'update-pending.json'), '{"version":"3.0.0","at":1}\n')
    stage(dir, Buffer.from('v4'), Buffer.from('n4'), '4.0.0')
    expect(readFileSync(join(dir, 'cli.js.prev'), 'utf8')).toBe('v3')
    // Nor does one whose backups are gone.
    rmSync(join(dir, 'notify.mjs.prev'))
    stage(dir, Buffer.from('v5'), Buffer.from('n5'), '5.0.0')
    expect(readFileSync(join(dir, 'cli.js.prev'), 'utf8')).toBe('v4')
  })

  it('tells which update the bundle on disk is, while no master has kept or rolled it back', () => {
    const dir = installed()
    expect(unjudgedUpdate(dir, sha('v1'))).toBeNull()
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    expect(unjudgedUpdate(dir, sha('v2'))).toBe('2.0.0')
    expect(unjudgedUpdate(dir, sha('v1'))).toBeNull()
    expect(unjudgedUpdate(dir, null)).toBeNull()
    confirm(dir)
    expect(unjudgedUpdate(dir, sha('v2'))).toBeNull()
    writeFileSync(join(dir, 'update-pending.json'), '{"version":"2.0.0","at":1}\n')
    expect(unjudgedUpdate(dir, sha('v2'))).toBeNull()
  })
})

describe('the canary\'s verdicts', () => {
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  it('tells a build that failed or names another version from a canary that could not be written', async () => {
    const dir = tempDir()
    expect(await runCanary(Buffer.from('console.log("9.9.9")\n'), dir, '9.9.9')).toEqual({ ok: true, ptyProtocol: 2 })
    expect(await runCanary(Buffer.from('console.log("loading…"); console.log("9.9.9")\n'), dir, '9.9.9')).toEqual({ ok: true, ptyProtocol: 2 })
    expect(await runCanary(Buffer.from('console.log("9.9.8")\n'), dir, '9.9.9')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is 9.9.8' })
    expect(await runCanary(Buffer.from(''), dir, '9.9.9')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is nothing' })
    expect(await runCanary(Buffer.from('console.log("1.2.3-beta.1+b7")\n'), dir, '9.9.9')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is 1.2.3-beta.1+b7' })
    // A last line that is not a version is a line of the build's own output, which can name the person's folders.
    expect(await runCanary(Buffer.from('console.log("loaded /Users/sentinel/x")\n'), dir, '9.9.9')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is text(24)' })
    expect(await runCanary(Buffer.from('console.log(JSON.stringify({ version: "9.9.8 at /Users/sentinel", ptyProtocol: 2 }))\n'), dir, '9.9.9'))
      .toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is text(24)' })
    expect(await runCanary(Buffer.from('process.exit(3)\n'), dir, '9.9.9')).toEqual({ ok: false, problem: 'failed', ended: 'exit 3' })
    expect(await runCanary(Buffer.from('process.kill(process.pid, "SIGKILL")\n'), dir)).toEqual({ ok: false, problem: 'failed', ended: 'signal SIGKILL' })
    expect(await canary(Buffer.from('console.log("anything")\n'), dir)).toBe(true)
    expect(await canary(Buffer.from('console.log("9.9.8")\n'), dir, '9.9.9')).toBe(false)
    const file = join(dir, 'not-a-folder')
    writeFileSync(file, '')
    expect(await runCanary(Buffer.from('console.log(1)\n'), file, '1')).toMatchObject({ ok: false, problem: 'unwritable' })
    expect(readdirSync(dir)).toEqual(['not-a-folder'])
  })

  it('keeps the event loop it shares with every session turning while the new build loads', async () => {
    // It ran with spawnSync inside the core: no terminal byte, hook or heartbeat for as long as the new
    // build took to answer, up to 15 s.
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 20)
    try {
      expect(await runCanary(Buffer.from('setTimeout(() => console.log("9.9.9"), 600)\n'), tempDir(), '9.9.9')).toEqual({ ok: true, ptyProtocol: 2 })
    } finally { clearInterval(timer) }
    expect(ticks).toBeGreaterThan(10)
  })

  it('gives up on a build that does not answer in time, in seconds as in milliseconds', async () => {
    expect(await runCanary(Buffer.from('setInterval(() => {}, 1000)\n'), tempDir(), '9.9.9', 300))
      .toEqual({ ok: false, problem: 'failed', ended: 'no answer within 300 ms' })
    expect(await runCanary(Buffer.from('setInterval(() => {}, 1000)\n'), tempDir(), '9.9.9', 1_000))
      .toEqual({ ok: false, problem: 'failed', ended: 'no answer within 1 s' })
  })

  it('kills a build that ignores the SIGTERM at its deadline, so the next check can run', async () => {
    const started = performance.now()
    const stubborn = Buffer.from("process.on('SIGTERM', () => {})\nsetInterval(() => {}, 1000)\n")
    expect(await runCanary(stubborn, tempDir(), '9.9.9', 300)).toEqual({ ok: false, problem: 'failed', ended: 'no answer within 300 ms' })
    // SIGTERM at 300 ms, ignored; SIGKILL two seconds on.
    expect(performance.now() - started).toBeLessThan(10_000)
  }, 20_000)

  // A build that answered while a process it started holds its output, as one started beside it at the same moment can on
  // Windows (#5749): the check waited as long as that process lived, and every later check with it (`checking`). What it
  // said may not all have been read, and a plain version cut short is still a version, so at the deadline it is no answer.
  it('gives up at its deadline on a build whose output another process holds', async () => {
    const pidFile = join(tempDir(), 'holder')
    const holding = Buffer.from(`import { spawn } from 'node:child_process'\nimport { writeFileSync } from 'node:fs'
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); console.log('9.9.9')\n`)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let bound: ReturnType<typeof setTimeout> | undefined
    try {
      expect(await Promise.race([runCanary(holding, tempDir(), '9.9.9', 1_000),
        new Promise<never>((_, reject) => { bound = setTimeout(() => reject(new Error('still waiting after 4000 ms')), 4_000) })]))
        .toEqual({ ok: false, problem: 'failed', ended: 'no answer within 1 s' })
      expect(warn.mock.calls).toEqual([['[probe] node: output held open by another process']])
    } finally {
      clearTimeout(bound)
      warn.mockRestore()
      try { process.kill(Number.parseInt(readFileSync(pidFile, 'utf8'), 10)) } catch { /* not started, or gone */ }
    }
  })

  // An answer that proves it is whole is taken from such a build: `version --json`'s line, which one cut short never parses,
  // and the follower's `{"off":true}`. Thrown away on a new Node, the build went in on the old one, recorded as one the new
  // Node does not run.
  it('takes an answer that proves it is whole from a build whose output another process holds', async () => {
    const pidFiles = [join(tempDir(), 'holder'), join(tempDir(), 'holder')]
    const holding = (pidFile: string, said: string) => Buffer.from(`import { spawn } from 'node:child_process'\nimport { writeFileSync } from 'node:fs'
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); console.log(${JSON.stringify(said)})\n`)
    const version = JSON.stringify({ version: '9.9.9', ptyProtocol: 3 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await Promise.all([
        runCanary(holding(pidFiles[0]!, version), tempDir(), '9.9.9', 3_000),
        runCanary(Buffer.from(`console.log(${JSON.stringify(version)})\n`), tempDir(), '9.9.9', 3_000, undefined, holding(pidFiles[1]!, '{"off":true}')),
      ])).toEqual([{ ok: true, ptyProtocol: 3 }, { ok: true, ptyProtocol: 3 }])
    } finally {
      warn.mockRestore()
      for (const pidFile of pidFiles) try { process.kill(Number.parseInt(readFileSync(pidFile, 'utf8'), 10)) } catch { /* not started, or gone */ }
    }
  })

  it('says why a canary that never ran failed', async () => {
    vi.resetModules()
    vi.doMock('./nodeRuntime.js', () => ({ managedNodePath: () => '/nonexistent/node' }))
    try {
      const { runCanary: runWithoutNode } = await import('./selfUpdate.js')
      expect(await runWithoutNode(Buffer.from('console.log(1)\n'), tempDir(), '1')).toMatchObject({ ok: false, problem: 'failed', ended: 'ENOENT' })
    } finally {
      vi.doUnmock('./nodeRuntime.js')
      vi.resetModules()
    }
  })
})

describe('the terminal host protocol a build needs (spec §5, the protocol rule)', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const notify = Buffer.from('export {}\n')
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** A build that answers `version --json` as a G build does, and plain `version` as every build does. */
  const build = (version: string, ptyProtocol: number): Buffer => Buffer.from(
    `console.log(process.argv.includes('--json') ? JSON.stringify({ version: ${JSON.stringify(version)}, ptyProtocol: ${ptyProtocol} }) : ${JSON.stringify(version)})\n`,
  )

  it('plain version output counts as protocol 2', async () => {
    const dir = tempDir()
    // A build from before G prints its version alone, `--json` or not.
    expect(await runCanary(Buffer.from('console.log("9.9.9")\n'), dir, '9.9.9')).toEqual({ ok: true, ptyProtocol: 2 })
    expect(await runCanary(Buffer.from('console.log("{not json")\n'), dir)).toEqual({ ok: true, ptyProtocol: 2 })
    // One that is not the JSON a G build prints is read as plain output too.
    expect(await runCanary(Buffer.from('console.log(JSON.stringify({ version: "9.9.9" }))\n'), dir)).toEqual({ ok: true, ptyProtocol: 2 })
    // A G build says its protocol; its JSON version is the one checked.
    expect(await runCanary(build('9.9.9', 3), dir, '9.9.9')).toEqual({ ok: true, ptyProtocol: 3 })
    expect(await runCanary(build('9.9.8', 3), dir, '9.9.9')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is 9.9.8' })
    expect(readdirSync(dir), 'the canary cleans up after itself').toEqual([])
  })

  it('a build needing a newer pty protocol waits, then stages once the host has it', async () => {
    const cli = build('9.9.9', 3)
    let downloads = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      if (url.endsWith('cli.js')) downloads++
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)) })
    let host: number | null = 2
    const dir = tempDir()
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
      installedPtyProtocol: () => host,
      onStaged: (version) => { staged.push(version) },
    })
    const waiting = "[update] 9.9.9 needs pty protocol 3; this machine's host speaks 2 — waiting for its payload"
    try {
      await vi.waitFor(() => expect(logs).toContain(waiting), { timeout: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(staged).toEqual([])
      expect(existsSync(join(dir, 'cli.js')), 'nothing is staged').toBe(false)
      expect(logs.filter((line) => line === waiting), 'said once').toHaveLength(1)
      expect(downloads, 'the bytes stay verified for the next tick').toBe(1)
      expect(errors).toEqual([])
      // The payload arrives (the PTY check, or install.ps1): the build goes ahead with the bytes it already has.
      host = 3
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
      expect(downloads).toBe(1)
      expect(readFileSync(join(dir, 'cli.js'))).toEqual(cli)
    } finally { poller.stop() }
    // A host whose protocol cannot be read holds nothing back, and neither does a build at the host's protocol.
    for (const [needs, speaks] of [[3, null], [2, 2]] as const) {
      const other = tempDir()
      const at = build('9.9.9', needs)
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.endsWith('/metadata.json')) {
          return new Response(JSON.stringify({ adapter: {
            version: '9.9.9',
            cli: { url: 'https://updates.test/cli.js', sha256: sha(at) },
            notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
          } }))
        }
        return new Response(url.endsWith('cli.js') ? at : notify)
      })
      const done: string[] = []
      const plain = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: other, intervalMs: 10,
        installedPtyProtocol: () => speaks,
        onStaged: (version) => { done.push(version) },
      })
      try {
        await vi.waitFor(() => expect(done).toEqual(['9.9.9']), { timeout: 5_000 })
      } finally { plain.stop() }
    }
  })

  /** A manifest naming [cli] as 9.9.9. */
  function serve(cli: Buffer): void {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
  }

  it('on Windows, a host whose protocol cannot be read counts as this CLI\'s own: a build that raises it waits', async () => {
    // No current-pty, or a `harness-pty.exe version` that failed or timed out: unknown must not mean "anything goes".
    serve(build('9.9.9', PTY_PROTOCOL + 1))
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10, platform: 'win32',
      installedPtyProtocol: () => null,
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(logs).toContain(`[update] 9.9.9 needs pty protocol ${PTY_PROTOCOL + 1}; this machine's host speaks ${PTY_PROTOCOL} — waiting for its payload`), { timeout: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(staged).toEqual([])
    } finally { poller.stop() }
  })

  it('asks the rule again under the lock, after beforeStage: a host that went back meanwhile holds the build', async () => {
    serve(build('9.9.9', 3))
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let locked = false
    const asked: string[] = []
    const staged: string[] = []
    const needs: number[] = []
    const dir = tempDir()
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
      withLock: async (fn) => { locked = true; try { return await fn() } finally { locked = false } },
      // Protocol 3 when the check asks; 2 under the lock, as after a rollback that landed in between.
      installedPtyProtocol: () => { asked.push(locked ? 'locked' : 'unlocked'); return locked ? 2 : 3 },
      beforeStage: async (protocol) => { needs.push(protocol); return null },
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(logs).toContain("[update] 9.9.9 needs pty protocol 3; this machine's host speaks 2 — waiting for its payload"), { timeout: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(staged).toEqual([])
      expect(existsSync(join(dir, 'cli.js'))).toBe(false)
      expect(asked.slice(0, 2)).toEqual(['unlocked', 'locked'])
      // beforeStage hears the protocol the build needs: a paired host goes in only for that one.
      expect(needs[0]).toBe(3)
    } finally { poller.stop() }
  })

  it('under the lock, trusts the protocol of the host that just went in from its canary, not a fresh read of it', async () => {
    // A just-installed harness-pty.exe whose `version` fails or times out reads as null, which on Windows counts as 2:
    // re-read, it would hold back the very build the paired host came for, with the host already in.
    serve(build('9.9.9', 3))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const staged: Array<[string, string | null]> = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10,
      installedPtyProtocol: () => 2,
      readyPtyProtocol: () => 3,
      beforeStage: async () => ({ version: '0.11.0', protocol: 3 }),
      onStaged: (version, ptyVersion) => { staged.push([version, ptyVersion]) },
    })
    try {
      await vi.waitFor(() => expect(staged).toEqual([['9.9.9', '0.11.0']]), { timeout: 5_000 })
    } finally { poller.stop() }
  })

  it('a paired host of the protocol the build needs lets it go ahead, the host first in the same lock hold', async () => {
    serve(build('9.9.9', 3))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let host = 2
    let ready: number | null = 2
    const order: string[] = []
    const staged: Array<[string, string | null]> = []
    const dir = tempDir()
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
      installedPtyProtocol: () => host,
      // A payload of another protocol is no help; once one of protocol 3 is ready, it goes in first.
      readyPtyProtocol: () => ready,
      beforeStage: async (protocol) => {
        if (ready !== protocol) return null
        order.push(`host ${existsSync(join(dir, 'cli.js')) ? 'after' : 'before'} the build`)
        host = 3
        ready = null
        return { version: '0.11.0', protocol: 3 }
      },
      onStaged: (version, ptyVersion) => { staged.push([version, ptyVersion]) },
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(staged).toEqual([])
      ready = 3
      await vi.waitFor(() => expect(staged).toEqual([['9.9.9', '0.11.0']]), { timeout: 5_000 })
      expect(order).toEqual(['host before the build'])
    } finally { poller.stop() }
  })
})

describe('a build that fails on its own merits (e2e/updateHostile.e2e.ts)', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const notify = Buffer.from('export {}\n')
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** A manifest naming `cli` (or, with `named`, another sha256 than the bytes served), counting downloads. */
  function serve(state: { cli: Buffer; named?: string; downloads: number }): void {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: state.named ?? sha(state.cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      if (url.endsWith('cli.js')) { state.downloads++; return new Response(state.cli) }
      return new Response(notify)
    })
  }
  const ticks = (n: number) => new Promise((resolve) => setTimeout(resolve, n * 10 + 5))

  it.each([
    ['whose bytes do not match its manifest', (state: { cli: Buffer; named?: string }) => { state.named = sha(Buffer.from('other bytes')) }, 'does not match its manifest (DigestMismatchError) —'],
    ['that fails its canary', (state: { cli: Buffer; named?: string }) => { state.cli = Buffer.from('process.exit(3)\n') }, 'failed its canary (exit 3)'],
    // Found by QA on a quiet machine: a canary can finish after the test's fixed 55 ms wait.
    ['that fails its delayed canary', (state: { cli: Buffer; named?: string }) => { state.cli = Buffer.from('setTimeout(() => process.exit(3), 150)\n') }, 'failed its canary (exit 3)'],
    ['that says it is another version', (state: { cli: Buffer; named?: string }) => { state.cli = Buffer.from('console.log("9.9.8")\n') }, 'failed its canary (it says it is 9.9.8)'],
  ])('is not downloaded again at every check: a build %s waits two intervals, then four, eight, …', async (_, breakIt, why) => {
    const state = { cli: Buffer.from('console.log("9.9.9")\n'), named: undefined as string | undefined, downloads: 0 }
    breakIt(state)
    serve(state)
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)) })
    let clock = 0
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10, now: () => clock,
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(state.downloads).toBe(1), { timeout: 5_000 })
      await vi.waitFor(() => expect(errors).toEqual([expect.stringContaining(`[update] 9.9.9 ${why}`)]), { timeout: 5_000 })
      await ticks(5)
      expect(state.downloads).toBe(1)
      expect(errors).toEqual([expect.stringContaining(`[update] 9.9.9 ${why}`)])
      expect(errors[0]).toMatch(/— not trying it again for 20 ms$/)
      clock = 20
      await vi.waitFor(() => expect(state.downloads).toBe(2), { timeout: 5_000 })
      await vi.waitFor(() => expect(errors[1]).toMatch(/— not trying it again for 40 ms$/), { timeout: 5_000 })
      clock = 59
      await ticks(5)
      expect(state.downloads).toBe(2)
      // Published again, fixed: a new entry in the manifest is tried at once.
      state.cli = Buffer.from('console.log("9.9.9")\n')
      state.named = undefined
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
      expect(state.downloads).toBe(3)
    } finally { poller.stop() }
  })

  it('downloads again at the next check, without waiting, when the network dropped the last download', async () => {
    const cli = Buffer.from('console.log("9.9.9")\n')
    let attempts = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      if (url.endsWith('cli.js') && ++attempts <= 2) throw new TypeError('terminated')
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { errors.push(parts.join(' ')) })
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10, now: () => 0,
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
      expect(attempts).toBe(3)
      expect(errors).toEqual(['[update] check failed (will retry): TypeError', '[update] check failed (will retry): TypeError'])
    } finally { poller.stop() }
  })

  it('waits at most an hour, however long the build stays broken', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const state = { cli: Buffer.from('process.exit(3)\n'), downloads: 0 }
      serve(state)
      const errors: string[] = []
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)) })
      // The real interval: ten minutes.
      const poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 600_000,
        onStaged: () => {},
      })
      for (const [tries, wait] of [[1, '1200 s'], [2, '2400 s'], [3, '3600 s'], [4, '3600 s']] as const) {
        while (errors.length < tries) await vi.advanceTimersByTimeAsync(600_000)
        expect(errors[tries - 1]).toMatch(new RegExp(`not trying it again for ${wait}$`))
      }
      expect(state.downloads).toBe(4)
      expect(REFUSED_RETRY_MAX_MS).toBe(3_600_000)
      poller.stop()
    } finally { vi.useRealTimers() }
  })

  it('writes the canary again at the next check when it could not, without downloading the build again', async () => {
    const state = { cli: Buffer.from('console.log("9.9.9")\n'), downloads: 0 }
    serve(state)
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)) })
    const dir = tempDir()
    // The install folder is not a folder: the canary cannot be written there, as on a full disk.
    const install = join(dir, 'install')
    writeFileSync(install, '')
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: install, intervalMs: 10,
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(errors.length).toBeGreaterThanOrEqual(2), { timeout: 5_000 })
      expect(errors[0]).toMatch(/^\[update\] could not write the canary for 9\.9\.9 \(.+\) — trying again next check$/)
      rmSync(install)
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
      expect(state.downloads).toBe(1)
    } finally { poller.stop() }
  })
})

describe('a rollback a full disk kept from being remembered (e2e/updateHostile.e2e.ts)', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** v2 staged over v1 and rolled back while the rejected list could not be written. */
  const rolledBackUnremembered = (): string => {
    const dir = tempDir()
    writeFileSync(join(dir, 'cli.js'), 'v1')
    writeFileSync(join(dir, 'notify.mjs'), 'n1')
    stage(dir, Buffer.from('v2'), Buffer.from('n2'), '2.0.0')
    // The list's write fails, as on a full disk.
    disk.refuse = join(dir, 'update-rejected.json')
    restore(dir)
    return dir
  }

  it('keeps the note of the build that failed, and puts it on the list once it can', () => {
    const dir = rolledBackUnremembered()
    expect(readFileSync(join(dir, 'cli.js'), 'utf8')).toBe('v1')
    expect(rejectedVersions(dir)).toEqual([])
    // Still no room: named all the same.
    expect(settleRolledBack(dir)).toBe('2.0.0')
    expect(existsSync(join(dir, 'update-pending.json'))).toBe(true)
    disk.refuse = ''
    expect(settleRolledBack(dir)).toBe('2.0.0')
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    expect(existsSync(join(dir, 'update-pending.json'))).toBe(false)
    expect(settleRolledBack(dir)).toBeNull()
    // Already on the list: the note only goes.
    writeFileSync(join(dir, 'update-pending.json'), JSON.stringify({ version: '2.0.0', sha256: sha(Buffer.from('v2')), at: 1 }))
    expect(settleRolledBack(dir)).toBe('2.0.0')
    expect(rejectedVersions(dir)).toEqual(['2.0.0'])
    // The note of an update still being judged names the bundle on disk; one from before notes named none.
    stage(dir, Buffer.from('v3'), Buffer.from('n3'), '3.0.0')
    expect(settleRolledBack(dir)).toBeNull()
    writeFileSync(join(dir, 'update-pending.json'), '{"version":"3.0.0","at":1}\n')
    expect(settleRolledBack(dir)).toBeNull()
  })

  it('is never staged by the background updater meanwhile', async () => {
    const dir = rolledBackUnremembered()
    const cli = Buffer.from('console.log("2.0.0")\n')
    const notify = Buffer.from('export {}\n')
    let downloads = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '2.0.0',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      downloads++
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { logs.push(String(line)) })
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10,
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(logs).toContain('[update] 2.0.0 was rolled back on this machine — waiting for a newer build (`harness update` installs it anyway)'), { timeout: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(staged).toEqual([])
      expect(downloads).toBe(0)
    } finally { poller.stop() }
  })
})

describe('a link that stalls without dropping (e2e/updateHostile.e2e.ts)', () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** A body that sends `first`, then a byte every `everyMs` if asked, and never ends. */
  const stalling = (first: Buffer, everyMs?: number): ReadableStream<Uint8Array> => {
    let timer: NodeJS.Timeout | undefined
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(first))
        if (everyMs) timer = setInterval(() => controller.enqueue(new Uint8Array([7])), everyMs)
      },
      cancel() { clearInterval(timer) },
    })
  }
  const limits = { idleMs: 60, deadlineMs: 400 }

  it('gives up on a download that goes quiet, one that trickles past its deadline, and one whose answer never starts', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/quiet.js')) return new Response(stalling(Buffer.from('half of it')))
      if (url.endsWith('/trickle.js')) return new Response(stalling(Buffer.from('a'), 20))
      return new Promise<Response>(() => {})
    })
    const started = Date.now()
    await expect(downloadVerified({ url: 'https://updates.test/quiet.js', sha256: 'x' }, limits))
      .rejects.toThrow(expect.objectContaining({ code: 'TRANSFER_STALLED', message: 'https://updates.test/quiet.js sent nothing for 60 ms' }))
    await expect(downloadVerified({ url: 'https://updates.test/trickle.js', sha256: 'x' }, limits))
      .rejects.toThrow(expect.objectContaining({ code: 'TRANSFER_DEADLINE', message: 'https://updates.test/trickle.js took longer than 400 ms in all' }))
    await expect(downloadVerified({ url: 'https://updates.test/silent.js', sha256: 'x' }, limits))
      .rejects.toBeInstanceOf(TransferStalledError)
    await expect(fetchManifest('https://updates.test/silent.json', 'adapter', limits)).rejects.toBeInstanceOf(TransferStalledError)
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('takes a whole answer that keeps coming, however slowly, within its deadline, and one with no body', async () => {
    const bytes = Buffer.from('console.log("9.9.9")\n')
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/empty.js')) return new Response(null, { status: 200 })
      let sent = 0
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          if (sent >= bytes.length) { controller.close(); return }
          controller.enqueue(new Uint8Array(bytes.subarray(sent, sent + 4)))
          sent += 4
        },
      }))
    })
    await expect(downloadVerified({ url: 'https://updates.test/slow.js', sha256: sha(bytes) }, { idleMs: 200, deadlineMs: 5_000 })).resolves.toEqual(bytes)
    await expect(downloadVerified({ url: 'https://updates.test/empty.js', sha256: sha(Buffer.alloc(0)) }, limits)).resolves.toEqual(Buffer.alloc(0))
  })

  it('gives a transfer of a known size the time its floor rate needs, and no more', async () => {
    // 40 bytes, four every 30 ms: about 300 ms, past a 100 ms deadline, within what 40 B/s needs (1 s).
    const bytes = Buffer.from('console.log("9.9.9") // forty bytes ...\n')
    expect(bytes.length).toBe(40)
    const slowly = (headers: Record<string, string> = {}) => {
      let sent = 0
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          if (sent >= bytes.length) { controller.close(); return }
          controller.enqueue(new Uint8Array(bytes.subarray(sent, sent + 4)))
          sent += 4
        },
      }), { headers })
    }
    vi.stubGlobal('fetch', async (url: string) => slowly(url.endsWith('/sized.js') ? { 'content-length': '40' } : {}))
    const floor = { idleMs: 200, deadlineMs: 100, floorBytesPerSecond: 40 }
    // By its Content-Length, or by the size the manifest names.
    await expect(downloadVerified({ url: 'https://updates.test/sized.js', sha256: sha(bytes) }, floor)).resolves.toEqual(bytes)
    await expect(downloadVerified({ url: 'https://updates.test/unsized.js', sha256: sha(bytes), size: 40 }, floor)).resolves.toEqual(bytes)
    // Of unknown size, or slower than the floor, the deadline stands.
    await expect(downloadVerified({ url: 'https://updates.test/unsized.js', sha256: sha(bytes) }, floor)).rejects.toThrow('took longer than 100 ms in all')
    await expect(downloadVerified({ url: 'https://updates.test/sized.js', sha256: sha(bytes) }, { ...floor, floorBytesPerSecond: 200 }))
      .rejects.toThrow('took longer than 200 ms in all (40 bytes at 200 B/s)')
    // The bundle's own: a slow but steady link finishes.
    expect(DOWNLOAD_LIMITS).toEqual({ idleMs: 60_000, deadlineMs: 15 * 60_000, floorBytesPerSecond: 1_024 })
  })

  it('reads a response with no stream whole, and sets no deadline for an infinite one', async () => {
    const bytes = Buffer.from('console.log("9.9.9")\n')
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/buffered.js')
      ? { ok: true, status: 200, body: null, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as unknown as Response
      : url.endsWith('/gone.js') ? { ok: false, status: 404, body: null } as unknown as Response
        : new Response(new ReadableStream<Uint8Array>({
          async pull(controller) { await new Promise((resolve) => setTimeout(resolve, 40)); controller.enqueue(new Uint8Array(bytes)); controller.close() },
        })))
    await expect(downloadVerified({ url: 'https://updates.test/buffered.js', sha256: sha(bytes) }, limits)).resolves.toEqual(bytes)
    await expect(downloadVerified({ url: 'https://updates.test/gone.js', sha256: 'x' }, limits)).rejects.toThrow('HTTP 404')
    // A timer given Infinity fires at once: an infinite deadline must be no deadline at all.
    await expect(downloadVerified({ url: 'https://updates.test/slow.js', sha256: sha(bytes) }, RUNTIME_DOWNLOAD_LIMITS)).resolves.toEqual(bytes)
    expect(RUNTIME_DOWNLOAD_LIMITS).toEqual({ idleMs: 300_000, deadlineMs: Number.POSITIVE_INFINITY })
  })

  it('is a failed check, tried again at the next one, with the limits it was given; the manifest gets at most its own', async () => {
    const cli = Buffer.from('console.log("9.9.9")\n')
    const notify = Buffer.from('export {}\n')
    let attempts = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      if (url.endsWith('cli.js') && ++attempts === 1) return new Response(stalling(cli.subarray(0, 4)))
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { errors.push(parts.join(' ')) })
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: tempDir(), intervalMs: 10,
      limits: { idleMs: 50, deadlineMs: 120_000 }, onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
      expect(attempts).toBe(2)
      expect(errors).toEqual(['[update] check failed (will retry): TransferStalledError TRANSFER_STALLED'])
    } finally { poller.stop() }
    expect(MANIFEST_LIMITS.deadlineMs).toBeLessThan(DOWNLOAD_LIMITS.deadlineMs)
  })
})

describe('self-update on Windows, over version folders', () => {
  afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs = []; pointer.fail = false })
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  const read = (cli: string, ...parts: string[]) => readFileSync(join(cli, ...parts), 'utf8')
  const layout = (current: string) => {
    const cli = join(tempDir(), 'cli')
    mkdirSync(join(cli, current), { recursive: true })
    writeFileSync(join(cli, current, 'cli.js'), `cli ${current}`)
    writeFileSync(join(cli, current, 'notify.mjs'), `notify ${current}`)
    writeFileSync(join(cli, 'current'), `${current}\n`)
    return cli
  }
  const stageWin = (cli: string, version: string) => stage(cli, Buffer.from(`cli ${version}`), Buffer.from(`notify ${version}`), version, 'win32')

  it('stages a build into its own folder and points cli\\current at it, never touching the build that runs', () => {
    const cli = layout('0.5.0')
    stageWin(cli, '0.5.1')
    expect(read(cli, '0.5.1', 'cli.js')).toBe('cli 0.5.1')
    expect(read(cli, 'current').trim()).toBe('0.5.1')
    expect(read(cli, 'notify.mjs')).toBe('notify 0.5.1')
    expect(read(cli, '0.5.0', 'cli.js')).toBe('cli 0.5.0')
    expect(existsSync(join(cli, 'cli.js'))).toBe(false)
    expect(readdirSync(cli).filter((name) => name.startsWith('.'))).toEqual([])
    // The bundle a master fingerprints is the one cli\current names: the update is still to be judged.
    expect(unjudgedUpdate(cli, sha('cli 0.5.1'))).toBe('0.5.1')
  })

  it('rolls back by pointing cli\\current at the build before, and remembers the one that failed', () => {
    const cli = layout('0.5.0')
    stageWin(cli, '0.5.1')
    restore(cli, 'win32')
    expect(read(cli, 'current').trim()).toBe('0.5.0')
    expect(read(cli, 'notify.mjs')).toBe('notify 0.5.0')
    expect(rejectedVersions(cli)).toEqual(['0.5.1'])
    expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
    // Nothing to go back to: the failure is still remembered.
    const fresh = layout('0.6.0')
    writeFileSync(join(fresh, 'update-pending.json'), JSON.stringify({ version: '0.6.0', sha256: sha('cli 0.6.0') }))
    restore(fresh, 'win32')
    expect(read(fresh, 'current').trim()).toBe('0.6.0')
    expect(rejectedVersions(fresh)).toEqual(['0.6.0'])
  })

  it('keeps the pending note when the pointer cannot be moved back, so the next start judges and rolls back again', () => {
    const cli = layout('0.5.0')
    stageWin(cli, '0.5.1')
    pointer.fail = true
    restore(cli, 'win32')
    expect(read(cli, 'current').trim()).toBe('0.5.1')
    expect(rejectedVersions(cli)).toEqual(['0.5.1'])
    expect(unjudgedUpdate(cli, sha('cli 0.5.1'))).toBe('0.5.1')
    expect(settleRolledBack(cli, 'win32')).toBeNull()
    pointer.fail = false
    restore(cli, 'win32')
    expect(read(cli, 'current').trim()).toBe('0.5.0')
    expect(rejectedVersions(cli)).toEqual(['0.5.1'])
    expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
  })

  it('rolls back to the last build kept when a newer one was staged during probation', () => {
    const cli = layout('0.5.0')
    stageWin(cli, '0.5.1')
    stageWin(cli, '0.5.2')
    restore(cli, 'win32')
    expect(read(cli, 'current').trim()).toBe('0.5.0')
    stageWin(cli, '0.5.3')
    confirm(cli)
    stageWin(cli, '0.5.4')
    restore(cli, 'win32')
    expect(read(cli, 'current').trim()).toBe('0.5.3')
  })

  it('needs the version, and puts the pending note back when the pointer cannot be moved', () => {
    const cli = layout('0.5.0')
    expect(() => stage(cli, Buffer.from(''), Buffer.from(''), undefined, 'win32')).toThrow(/needs its version/)
    pointer.fail = true
    expect(() => stageWin(cli, '0.5.1')).toThrow('EPERM')
    expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
    writeFileSync(join(cli, 'update-pending.json'), '{"version":"0.4.9"}\n')
    expect(() => stageWin(cli, '0.5.1')).toThrow('EPERM')
    expect(read(cli, 'update-pending.json')).toBe('{"version":"0.4.9"}\n')
    expect(read(cli, 'current').trim()).toBe('0.5.0')
  })

  it('keeps the build in use and the one to roll back to, and retires the rest', async () => {
    const cli = layout('0.5.0')
    for (const version of ['0.4.0', '0.4.1', '0.4.2']) stageWin(cli, version)
    writeFileSync(join(cli, 'current'), '0.5.0\n')
    rmSync(join(cli, 'update-pending.json'))
    writeFileSync(join(cli, 'update-rejected.json'), '["0.4.2"]\n')
    const remove = (path: string) => rmSync(path, { recursive: true, force: true })
    expect((await retireCliVersions(cli, { rows: async () => [], remove, log: () => {} })).sort()).toEqual(['0.4.0', '0.4.2'])
    expect(versionsOnDisk(cli).sort()).toEqual(['0.4.1', '0.5.0'])
    // On probation, the build to roll back to is the pending note's.
    stageWin(cli, '0.5.1')
    expect(await retireCliVersions(cli, { rows: async () => [], remove, log: () => {} })).toEqual(['0.4.1'])
    // No pointer: nothing proves which build is in use.
    rmSync(join(cli, 'current'))
    expect(await retireCliVersions(cli, { rows: async () => [], remove, log: () => {} })).toEqual([])
  })

  it('judges what to keep after reading the process table: a stage meanwhile keeps the build it points at', async () => {
    const cli = layout('0.5.0')
    for (const version of ['0.4.0', '0.3.0', '0.2.0']) stageWin(cli, version)
    writeFileSync(join(cli, 'current'), '0.5.0\n')
    rmSync(join(cli, 'update-pending.json'))
    const remove = (path: string) => rmSync(path, { recursive: true, force: true })
    // The updater's own stage, inside the read (the spawn lock nests within a process): cli\current moves to 0.3.0,
    // a build already on disk that was neither in use nor the one to roll back to.
    const rows = async () => { stageWin(cli, '0.3.0'); return [] }
    expect((await retireCliVersions(cli, { rows, remove, log: () => {} })).sort()).toEqual(['0.2.0', '0.4.0'])
    expect(read(cli, 'current').trim()).toBe('0.3.0')
    expect(versionsOnDisk(cli).sort()).toEqual(['0.3.0', '0.5.0'])
  })

  it('settles a build rolled back without remembering it, against the build cli\\current names', () => {
    const cli = layout('0.5.0')
    stageWin(cli, '0.5.1')
    expect(settleRolledBack(cli, 'win32')).toBeNull()
    writeFileSync(join(cli, 'current'), '0.5.0\n')
    expect(settleRolledBack(cli, 'win32')).toBe('0.5.1')
    expect(rejectedVersions(cli)).toEqual(['0.5.1'])
    rmSync(join(cli, 'current'))
    writeFileSync(join(cli, 'update-pending.json'), JSON.stringify({ version: '0.5.2', sha256: 'x' }))
    expect(settleRolledBack(cli, 'win32')).toBe('0.5.2')
  })
})

describe('the automatic updater on Windows, judged against the build cli\\current names', () => {
  // A master superseded by a newer build (another process's update, or the installer) still runs from its
  // old version folder. Its own version says nothing about what is installed: the pointer does.
  const cliSource = Buffer.from('console.log("9.9.9")\n')
  const notifySource = Buffer.from('export {}\n')
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  let manifestChecks = 0

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
    manifestChecks = 0
  })

  function serveUpdate(): void {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        manifestChecks++
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cliSource) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notifySource) },
        } }))
      }
      return new Response(url.endsWith('cli.js') ? cliSource : notifySource)
    })
  }

  const installed = (version: string): string => {
    const cli = join(tempDir(), 'cli')
    mkdirSync(join(cli, version), { recursive: true })
    writeFileSync(join(cli, version, 'cli.js'), `cli ${version}`)
    writeFileSync(join(cli, version, 'notify.mjs'), `notify ${version}`)
    writeFileSync(join(cli, 'current'), `${version}\r\n`)
    return cli
  }

  it('stages nothing older than the build cli\\current names, however old the running build is', async () => {
    serveUpdate()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const cli = installed('9.9.10')
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: cli, intervalMs: 10, platform: 'win32',
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(manifestChecks).toBeGreaterThanOrEqual(3), { timeout: 5_000 })
    } finally { poller.stop() }
    expect(staged).toEqual([])
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.10\r\n')
    expect(existsSync(join(cli, '9.9.9'))).toBe(false)
    expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
  })

  it('stages nothing when cli\\current moves past the build while it downloads, and says so once', async () => {
    // The gate saw 9.9.8 installed; by the time the lock is held, the installer or another process put in 9.9.10.
    serveUpdate()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const cli = installed('9.9.8')
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: cli, intervalMs: 10, platform: 'win32',
      withLock: async (fn) => {
        mkdirSync(join(cli, '9.9.10'))
        writeFileSync(join(cli, '9.9.10', 'cli.js'), 'cli 9.9.10')
        writeFileSync(join(cli, '9.9.10', 'notify.mjs'), 'notify 9.9.10')
        writeFileSync(join(cli, 'current'), '9.9.10\r\n')
        return fn()
      },
      onStaged: (version) => { staged.push(version) },
    })
    const said = (): unknown[][] => log.mock.calls.filter(([line]) => String(line).includes('is no longer an update'))
    try {
      await vi.waitFor(() => expect(said()).toHaveLength(1), { timeout: 5_000 })
      const checks = manifestChecks
      await vi.waitFor(() => expect(manifestChecks).toBeGreaterThanOrEqual(checks + 3), { timeout: 5_000 })
    } finally { poller.stop() }
    expect(said()).toEqual([['[update] 9.9.9 is no longer an update: the installed build is now 9.9.10. Nothing was staged.']])
    expect(staged).toEqual([])
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.10\r\n')
    expect(existsSync(join(cli, '9.9.9'))).toBe(false)
    expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
  })

  it('judges against its own version when cli\\current cannot be read', async () => {
    serveUpdate()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const cli = installed('9.9.10')
    writeFileSync(join(cli, 'current'), '..\r\n')
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: cli, intervalMs: 10, platform: 'win32',
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 5_000 })
    } finally { poller.stop() }
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.9\r\n')
    expect(readFileSync(join(cli, '9.9.9', 'cli.js'))).toEqual(cliSource)
  })
})

describe('an update that moves the daemon to Node 24', { timeout: 20_000 }, () => {
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const runtime = env.ADAPTER_RUNTIME_DIR
  const currentNode = join(runtime, 'current-node')
  const v22 = join(runtime, 'node-v22.23.2-test', 'bin', 'node')
  const v24 = join(runtime, 'node-v24.22.2-test', 'bin', 'node')
  const newer = join(runtime, 'node-v24.23.0-test', 'bin', 'node')
  const note = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'update-pending.json'), 'utf8'))
  // The managed Nodes the suite's own runtime folder holds (vitest.setup.ts), each started before any test runs it
  // (testing/placeNode.ts): links of the run's Node, or, on a Node with libnode beside it, copies of their own, each
  // started as it is placed. A fresh copy's first start is the slow one: 2 to 4 s on a loaded Mac against
  // 0.04 s after (2026-11-19). Copied before each test, it ran inside the tests' 10 s waits for a canary on it, and 1 to
  // 7 of them failed a run under load. The copies also timed out the hook at the default 10 s on a loaded CI runner
  // (2026-11-14, run 43603619102).
  beforeAll(() => {
    for (const node of [v22, v24, newer]) placeNode(node)
  }, 60_000)
  afterAll(() => {
    for (const node of [v22, v24, newer]) rmSync(dirname(dirname(node)), { recursive: true, force: true })
  })
  beforeEach(() => { writeFileSync(currentNode, `${v22}\n`) })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    rmSync(currentNode, { force: true })
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  function serveUpdate(cli: Buffer): void {
    const notify = Buffer.from('export {}\n')
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9', cli: { url: 'https://updates.test/cli.js', sha256: sha(cli) }, notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notify) },
        } }))
      }
      return new Response(url.endsWith('cli.js') ? cli : notify)
    })
  }
  /** Node 24 put in place as `ensureNodeFollowsPin` does: installed and answering, `current-node` left alone. */
  const installs24 = (events: string[], node = v24) => async () => {
    events.push(`ensure on ${managedNodePath()}`)
    return { node, reason: null, pin: nodeVersionOf(node) }
  }
  const updater = (dir: string, events: string[], ensure = installs24(events)) => startSelfUpdater({
    currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
    node: { ensure, running: v22 },
    onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
  })

  it('installs Node 24 before staging the build, whose canary runs on it', async () => {
    // A build that says its version only on Node 24: the canary runs on the Node the next daemon runs on.
    serveUpdate(Buffer.from('console.log(process.execPath.includes("node-v24.") ? "9.9.9" : "on " + process.execPath)\n'))
    const dir = tempDir()
    const events: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      node: { ensure: installs24(events), running: v22 },
      onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
    })
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v24}`])
    // The rollback's way back.
    expect(note(dir)).toMatchObject({ version: '9.9.9', previousNode: v22 })
    expect(nodeMigration(dir)).toBeNull()
    // What `harness status` and the counts compare the daemon's Node with.
    expect(nodePin(dir)).toBe('24.22.2')
  })

  it('leaves current-node on the Node the daemon runs on while the canary on Node 24 runs, and after it refuses the build', async () => {
    // The canary says where it ran and what current-node named meanwhile; neither answer is the version, so it refuses.
    serveUpdate(Buffer.from(`const named = process.getBuiltinModule('fs').readFileSync(${JSON.stringify(currentNode)}, 'utf8')
console.log(process.execPath.includes('node-v24.') ? (named.includes('node-v24.') ? 'named 24 early' : 'on 24, current-node untouched') : 'not on 24')\n`))
    const dir = tempDir()
    const events: string[] = []
    const refused = vi.spyOn(console, 'error').mockImplementation(() => {})
    const poller = updater(dir, events)
    try {
      await vi.waitFor(() => expect(refused.mock.calls.flat().join('\n')).toContain('failed its canary'), { timeout: 10_000 })
    } finally { poller.stop() }
    // The log says a canary's line that is not a version by its length alone: the three answers' lengths differ.
    expect(refused.mock.calls.flat().join('\n')).toContain(`failed its canary (it says it is text(${'on 24, current-node untouched'.length}))`)
    // A refused build is tried again 40 ms on, so another check may have begun before the stop: none staged.
    expect([...new Set(events)]).toEqual([`ensure on ${v22}`])
    expect(managedNodePath()).toBe(v22)
  })

  it('stages a build that runs on the Node before but not on Node 24 without the switch, and records that 24 does not run', async () => {
    serveUpdate(Buffer.from('if (process.execPath.includes("node-v24.")) process.exit(3)\nconsole.log("9.9.9")\n'))
    const dir = tempDir()
    const events: string[] = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const poller = updater(dir, events)
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v22}`])
    expect(nodeMigration(dir)).toBe('does-not-run')
    expect(failedNode(dir)).toBe(v24)
  })

  // A rollback cannot tell whether the build or the Node failed, and the release that moves the fleet's Node may be rolled
  // back for its own fault: a Node gets one more try with a later build, then is held until the manifest offers another
  // (#5431). Each try and each hold is one line: the pin and the try, nothing else.
  it('moves again once to a Node a rollback moved the daemon off, holds it after a second rollback, and moves to another', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const said = () => lines.filter((line) => line.startsWith('[update] node-'))
    const rollBack = () => {
      writeFileSync(join(dir, 'cli.js'), 'old')
      writeFileSync(join(dir, 'notify.mjs'), 'old')
      stage(dir, Buffer.from('new'), Buffer.from('new'), '9.9.8', 'darwin', v22)
      writeFileSync(currentNode, `${v24}\n`)
      restore(dir)
    }
    const run = async (from: string, node = v24): Promise<string[]> => {
      const events: string[] = []
      const poller = startSelfUpdater({
        currentVersion: from, url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
        node: { ensure: installs24(events, node), running: v22 },
        onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
      })
      try {
        await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
      } finally { poller.stop() }
      confirm(dir)
      return events
    }
    rollBack()
    expect(failedNode(dir)).toBe(v24)
    // The second try: the build goes in on the same Node 24.
    expect(await run('9.9.7')).toEqual([`ensure on ${v22}`, `staged with ${v24}`])
    expect(said()).toEqual(['[update] node-try: 24.22.2, try 2 of 2'])
    rollBack()
    // Held: the build goes in on 22, and the record stands.
    expect(await run('9.9.7')).toEqual([`ensure on ${v22}`, `staged with ${v22}`])
    expect(said()).toEqual(['[update] node-try: 24.22.2, try 2 of 2', '[update] node-held: 24.22.2, after try 2 of 2'])
    expect(nodeMigration(dir)).toBe('rolled-back')
    expect(failedNode(dir)).toBe(v24)
    expect(nodePin(dir)).toBe('24.22.2')
    // A Node 24 the manifest offers since: its first try.
    expect(await run('9.9.7', newer)).toEqual([`ensure on ${v22}`, `staged with ${newer}`])
    expect(said().at(-1)).toBe('[update] node-try: 24.23.0, try 1 of 2')
    expect(nodeMigration(dir)).toBeNull()
    expect(nodePin(dir)).toBe('24.23.0')
  })

  it('holds a Node a build did not run on at once: only a rollback earns a second try', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(String(line)) })
    writeFileSync(currentNode, `${v24}\n`)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(putNodeBack(dir, v22, 'does-not-run')).toBe(v22)
    const events: string[] = []
    const poller = updater(dir, events)
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v22}`])
    expect(lines.filter((line) => line.startsWith('[update] node-'))).toEqual(['[update] node-held: 24.22.2, after try 1 of 2'])
  })

  // A build checked while the manifest could not be read records that reason over the rollback's, and keeps the Node.
  it('still gives a rolled-back Node its second try after a build that could not read the manifest', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(currentNode, `${v24}\n`)
    expect(putNodeBack(dir, v22, 'rolled-back')).toBe(v22)
    const run = async (ensure: () => Promise<{ node: string | null; reason: 'manifest-unreachable' | null; pin: string | null }>, events: string[]) => {
      const poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
        node: { ensure, running: v22 },
        onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
      })
      try {
        await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
      } finally { poller.stop() }
      confirm(dir)
      return events
    }
    const unreachable: string[] = []
    expect(await run(async () => {
      unreachable.push(`ensure on ${managedNodePath()}`)
      return { node: v22, reason: 'manifest-unreachable', pin: null }
    }, unreachable)).toEqual([`ensure on ${v22}`, `staged with ${v22}`])
    writeFileSync(currentNode, `${v22}\n`)
    const events: string[] = []
    expect(await run(installs24(events), events)).toEqual([`ensure on ${v22}`, `staged with ${v24}`])
    expect(lines.filter((line) => line.startsWith('[update] node-'))).toEqual(['[update] node-try: 24.22.2, try 2 of 2'])
  })

  // The record can still name the Node the daemon now runs on: its core has not settled it yet, or could not write.
  it('says no try for the Node the daemon already runs on', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(String(line)) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(currentNode, `${v24}\n`)
    expect(putNodeBack(dir, v22, 'rolled-back')).toBe(v22)
    writeFileSync(currentNode, `${v24}\n`)
    const events: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      node: { ensure: installs24(events), running: v24 },
      onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
    })
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(events).toEqual([`ensure on ${v24}`, `staged with ${v24}`])
    expect(lines.filter((line) => line.startsWith('[update] node-'))).toEqual([])
  })

  it('stages on the Node the daemon runs on when current-node cannot be named, and says it cannot switch', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const events: string[] = []
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    // current-node's write fails, as on a full disk.
    disk.refuse = currentNode
    const poller = updater(dir, events)
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop(); disk.refuse = '' }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v22}`])
    expect(said.mock.calls.flat().join('\n')).toContain('[update] could not name the new Node in current-node (')
    expect(said.mock.calls.flat().join('\n'), 'no path on the line').not.toContain(v24)
    expect(nodeMigration(dir)).toBe('cannot-switch')
    // Node 24 did not fail here: the next update may move to it.
    expect(failedNode(dir)).toBeNull()
  })

  it('puts current-node back on the Node the master runs on when the lean bundle does not answer on Node 24', () => {
    const dir = tempDir()
    writeFileSync(currentNode, `${v24}\n`)
    expect(putNodeBack(dir, v22, 'does-not-run')).toBe(v22)
    expect(readFileSync(currentNode, 'utf8')).toBe(`${v22}\n`)
    expect(nodeMigration(dir)).toBe('does-not-run')
    expect(failedNode(dir)).toBe(v24)
  })

  // An emptied current-node stops Harness from starting until a reinstall; it moves once an update.
  it('flushes current-node before it is renamed into place, and its folder after', () => {
    const dir = tempDir()
    writeFileSync(currentNode, `${v24}\n`)
    disk.events = []
    putNodeBack(dir, v22, 'does-not-run')
    const at = disk.events.indexOf(`rename ${currentNode}`)
    expect(disk.events.slice(at - 1, at + (directorySyncSupported() ? 2 : 1)))
      .toEqual(['flush file', `rename ${currentNode}`, ...(directorySyncSupported() ? ['flush folder'] : [])])
  })

  it('stages the build when Node 24 does not go in, and records why for `harness status`', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const staged: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 20,
      node: { ensure: async () => ({ node: v22, reason: 'download-failed' as const, pin: '24.22.2' }), running: v22 },
      onStaged: (version) => { staged.push(version) },
    })
    try {
      await vi.waitFor(() => expect(staged).toEqual(['9.9.9']), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(nodeMigration(dir)).toBe('download-failed')
    expect(nodePin(dir)).toBe('24.22.2')
    expect(managedNodePath()).toBe(v22)
  })

  // A full disk keeps the canary from being written, and the Node's download from going in: asked at every check, the
  // Node's archive was fetched again each minute until the disk had room.
  it('asks for the Node once per build, when the canary could not be written and is written again next check', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const dir = tempDir()
    const events: string[] = []
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(String(line)) })
    disk.refuse = join(dir, '.canary-')
    const poller = updater(dir, events)
    try {
      await vi.waitFor(() => expect(errors.filter((line) => line.includes('could not write the canary')).length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
      disk.refuse = ''
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop(); disk.refuse = '' }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v24}`])
  })

  it('puts current-node back on the Node the update moved the daemon off when it is rolled back, and says so', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'cli.js'), 'old')
    writeFileSync(join(dir, 'notify.mjs'), 'old')
    stage(dir, Buffer.from('new'), Buffer.from('new'), '9.9.9', 'darwin', v22)
    writeFileSync(currentNode, `${v24}\n`)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(restore(dir)).toBe(v22)
    // One line, with its code, and no path: the log leaves the machine with an export.
    expect(said.mock.calls.map((call) => call.join(' '))).toEqual(['[update] ✗ Node back on the one before: rolled-back'])
    expect(readFileSync(currentNode, 'utf8')).toBe(`${v22}\n`)
    expect(statSync(currentNode).mode & 0o777).toBe(0o600)
    expect(nodeMigration(dir)).toBe('rolled-back')
    expect(failedNode(dir)).toBe(v24)
    expect(readFileSync(join(dir, 'cli.js'), 'utf8')).toBe('old')
    // An update that moved no Node leaves it be.
    stage(dir, Buffer.from('newer'), Buffer.from('newer'), '9.9.10', 'darwin', v22)
    expect(restore(dir)).toBeNull()
    expect(managedNodePath()).toBe(v22)
    // A Node the product did not lay down is never written there.
    stage(dir, Buffer.from('newest'), Buffer.from('newest'), '9.9.11', 'darwin', '/usr/local/bin/node')
    writeFileSync(currentNode, `${v24}\n`)
    expect(restore(dir)).toBeNull()
    expect(managedNodePath()).toBe(v24)
  })

  it('keeps the Node to go back to when a newer build is staged during probation, as it keeps the backup', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'cli.js'), 'kept')
    writeFileSync(join(dir, 'notify.mjs'), 'kept')
    stage(dir, Buffer.from('on probation'), Buffer.from('on probation'), '9.9.9', 'darwin', v22)
    // The core on probation runs on Node 24, and stages the next build.
    stage(dir, Buffer.from('newer'), Buffer.from('newer'), '9.9.10', 'darwin', v24)
    expect(note(dir)).toMatchObject({ version: '9.9.10', previousNode: v22 })
  })

  it('on Windows, names Node 24 in current-node before the handover, whose launcher reads it, and goes back on a rollback', async () => {
    serveUpdate(Buffer.from('console.log("9.9.9")\n'))
    const cli = join(tempDir(), 'cli')
    mkdirSync(join(cli, '1.0.0'), { recursive: true })
    writeFileSync(join(cli, '1.0.0', 'cli.js'), 'cli 1.0.0')
    writeFileSync(join(cli, '1.0.0', 'notify.mjs'), 'notify 1.0.0')
    writeFileSync(join(cli, 'current'), '1.0.0\r\n')
    const events: string[] = []
    const poller = startSelfUpdater({
      currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir: cli, intervalMs: 20, platform: 'win32',
      node: { ensure: installs24(events), running: v22 },
      // The master asks its core to hand over, and the handover's harness-launch.exe starts the next master.
      onStaged: () => { events.push(`staged with ${managedNodePath()}`) },
    })
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 10_000 })
    } finally { poller.stop() }
    expect(events).toEqual([`ensure on ${v22}`, `staged with ${v24}`])
    expect(note(cli)).toMatchObject({ version: '9.9.9', previous: '1.0.0', previousNode: v22 })
    expect(restore(cli, 'win32')).toBe(v22)
    expect(readFileSync(currentNode, 'utf8')).toBe(`${v22}\r\n`)
    expect(readFileSync(join(cli, 'current'), 'utf8').trim()).toBe('1.0.0')
  })
})

describe('the inbox follower\'s file (Windows)', () => {
  // inbox.mjs: the dial's inbox follower, which harness.exe starts instead of cli.js when its version folder holds it
  // (docs/plans/2026-11-27-windows-follower-ram-design.md, section 5).
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const cliSource = Buffer.from('console.log("9.9.9")\n')
  const notifySource = Buffer.from('export {}\n')
  const inboxSource = Buffer.from('console.log(\'{"off":true}\')\n')
  const cliRef = { url: 'https://updates.test/cli.js', sha256: sha(cliSource) }
  const notifyRef = { url: 'https://updates.test/notify.mjs', sha256: sha(notifySource) }
  const inboxRef = { url: 'https://updates.test/inbox.mjs', sha256: sha(inboxSource), size: inboxSource.length }
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  it('reads inbox as optional: kept with a url and a sha256, ignored in any other shape', async () => {
    let inbox: unknown
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ adapter: { version: '9.9.9', cli: cliRef, notify: notifyRef, inbox } })))
    const read = (value: unknown): Promise<UpdateEntry | null> => { inbox = value; return fetchManifest('https://updates.test/metadata.json', 'adapter') }
    expect(await read(inboxRef)).toEqual({ version: '9.9.9', cli: cliRef, notify: notifyRef, inbox: inboxRef })
    for (const value of ['inbox.mjs', null, [], { url: 1, sha256: inboxRef.sha256 }, { url: inboxRef.url }]) {
      expect(await read(value), JSON.stringify(value)).toEqual({ version: '9.9.9', cli: cliRef, notify: notifyRef })
    }
  })

  it('downloads inbox.mjs on Windows only, and only when the manifest names it', async () => {
    const fetched: string[] = []
    let served = inboxSource
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url)
      return new Response(url === cliRef.url ? cliSource : url === notifyRef.url ? notifySource : served)
    })
    const named: UpdateEntry = { version: '9.9.9', cli: cliRef, notify: notifyRef, inbox: inboxRef }
    const unnamed: UpdateEntry = { version: '9.9.9', cli: cliRef, notify: notifyRef }
    const download = async (entry: UpdateEntry, platform: NodeJS.Platform) => {
      fetched.length = 0
      const build = await downloadBuild(entry, platform)
      return { build, fetched: [...fetched] }
    }
    expect(await download(named, 'win32')).toEqual({
      build: { cliBuf: cliSource, notifyBuf: notifySource, inboxBuf: inboxSource }, fetched: [cliRef.url, notifyRef.url, inboxRef.url],
    })
    for (const platform of ['darwin', 'linux'] as const) {
      expect(await download(named, platform), platform).toEqual({
        build: { cliBuf: cliSource, notifyBuf: notifySource, inboxBuf: null }, fetched: [cliRef.url, notifyRef.url],
      })
    }
    expect(await download(unnamed, 'win32')).toEqual({
      build: { cliBuf: cliSource, notifyBuf: notifySource, inboxBuf: null }, fetched: [cliRef.url, notifyRef.url],
    })
    served = Buffer.from('other bytes')
    await expect(downloadBuild(named, 'win32')).rejects.toBeInstanceOf(DigestMismatchError)
  })

  it('canaries inbox.mjs after cli.js: a refused id answers {"off":true} and exits 0', async () => {
    const dir = tempDir()
    const canaryOf = (inbox: string, cli = 'console.log("9.9.9")\n', timeoutMs?: number) =>
      runCanary(Buffer.from(cli), dir, '9.9.9', timeoutMs, undefined, Buffer.from(inbox))
    // The follower's line, with `canary` for a session id: the only one this fake answers off to.
    const follower = 'if (process.argv.slice(2).join(" ") !== "device claude inbox canary") process.exit(2)\nconsole.log(\'{"off":true}\')\n'
    expect(await canaryOf(follower)).toEqual({ ok: true, ptyProtocol: 2 })
    expect(await canaryOf('process.exit(1)\n')).toEqual({ ok: false, problem: 'failed', ended: 'inbox.mjs: exit 1' })
    expect(await canaryOf('console.log("{}")\n')).toEqual({ ok: false, problem: 'failed', ended: 'inbox.mjs: another answer' })
    // A canary folder that will not take inbox.mjs: here cli.js leaves a folder in its place.
    const squatter = 'import { mkdirSync } from "node:fs"\nmkdirSync(new URL("inbox.mjs", import.meta.url))\nconsole.log("9.9.9")\n'
    expect(await canaryOf(follower, squatter)).toMatchObject({ ok: false, problem: 'unwritable' })
    // inbox.mjs runs only once cli.js passed: this fake leaves a mark where the test looks.
    const marker = join(tempDir(), 'inbox ran')
    const marking = `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(marker)}, "")\nconsole.log('{"off":true}')\n`
    expect(await canaryOf(marking)).toEqual({ ok: true, ptyProtocol: 2 })
    expect(existsSync(marker), 'the marking fake runs after a cli.js that passed').toBe(true)
    rmSync(marker)
    expect(await canaryOf(marking, 'process.exit(3)\n')).toEqual({ ok: false, problem: 'failed', ended: 'exit 3' })
    expect(await canaryOf(marking, 'console.log("9.9.8")\n')).toEqual({ ok: false, problem: 'wrong-version', ended: 'it says it is 9.9.8' })
    expect(existsSync(marker)).toBe(false)
    expect(readdirSync(dir), 'the canary cleans up after itself').toEqual([])
  })

  it('fails an inbox.mjs that never answers, on its own deadline once cli.js answered', async () => {
    // The canary's clock is a fake one, moved only once the silent fake has dialed the test back: cli.js gets as long as
    // it takes on a busy machine (a shared real second failed there), and inbox.mjs exactly its limit.
    let dialed: () => void = () => {}
    const started = new Promise<void>((resolve) => { dialed = resolve })
    const server = createServer((socket) => { socket.destroy(); dialed() })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const silent = `import { connect } from "node:net"\nconnect(${port}, "127.0.0.1")\nsetInterval(() => {}, 1000)\n`
      const result = runCanary(Buffer.from('console.log("9.9.9")\n'), tempDir(), '9.9.9', 1_000, undefined, Buffer.from(silent))
      // A canary that ended before the fake dialed (cli.js failed, or the fake did) shows how it ended below, rather
      // than holding the test to its own timeout.
      await Promise.race([started, result])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await result).toEqual({ ok: false, problem: 'failed', ended: 'inbox.mjs: no answer within 1 s' })
    } finally {
      vi.useRealTimers()
      server.close()
    }
  })

  it('stages inbox.mjs into the version folder on Windows, and never off it', () => {
    const cli = join(tempDir(), 'cli')
    stage(cli, cliSource, notifySource, '9.9.9', 'win32', null, inboxSource)
    expect(readFileSync(join(cli, '9.9.9', 'inbox.mjs'))).toEqual(inboxSource)
    const dir = tempDir()
    stage(dir, cliSource, notifySource, '9.9.9', 'darwin', null, inboxSource)
    expect(readFileSync(join(dir, 'cli.js'))).toEqual(cliSource)
    expect(readdirSync(dir)).not.toContain('inbox.mjs')
  })
})

describe('the automatic updater and inbox.mjs (Windows)', () => {
  // The background updater on every Windows install: the manifest's inbox.mjs is downloaded, checked and canaried as
  // cli.js is, and goes into the version folder with it (docs/plans/2026-11-27-windows-follower-ram-design.md, section 5).
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const cliSource = Buffer.from('console.log("9.9.9")\n')
  const notifySource = Buffer.from('export {}\n')
  const inboxSource = Buffer.from('console.log(\'{"off":true}\')\n')
  const inboxUrl = 'https://updates.test/inbox.mjs'
  const named = (bytes: Buffer) => ({ url: inboxUrl, sha256: sha(bytes), size: bytes.length })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
  })

  /** The update server: the manifest's `inbox` (undefined: none), the inbox.mjs bytes it serves, how many fetches of
   *  them answer 404 first, and every URL fetched. */
  interface Server { inbox: unknown; bytes: Buffer; failures: number; fetched: string[] }
  function serveUpdate(inbox: unknown, bytes = inboxSource): Server {
    const server: Server = { inbox, bytes, failures: 0, fetched: [] }
    vi.stubGlobal('fetch', async (url: string) => {
      server.fetched.push(url)
      if (url.endsWith('/metadata.json')) {
        return new Response(JSON.stringify({ adapter: {
          version: '9.9.9',
          cli: { url: 'https://updates.test/cli.js', sha256: sha(cliSource) },
          notify: { url: 'https://updates.test/notify.mjs', sha256: sha(notifySource) },
          inbox: server.inbox,
        } }))
      }
      if (url === inboxUrl && server.failures > 0) { server.failures--; return new Response('', { status: 404 }) }
      return new Response(url === inboxUrl ? server.bytes : url.endsWith('cli.js') ? cliSource : notifySource)
    })
    return server
  }
  const inboxFetches = (server: Server): number => server.fetched.filter((url) => url === inboxUrl).length

  const installed = (version: string): string => {
    const cli = join(tempDir(), 'cli')
    mkdirSync(join(cli, version), { recursive: true })
    writeFileSync(join(cli, version, 'cli.js'), `cli ${version}`)
    writeFileSync(join(cli, version, 'notify.mjs'), `notify ${version}`)
    writeFileSync(join(cli, 'current'), `${version}\r\n`)
    return cli
  }

  /** Runs the updater over [dir] until it stages, or logs an error [stopsAt] matches, then stops it. No deadline of its
   *  own: a real canary takes what a loaded machine needs, within the test's. */
  function update(
    dir: string, extra: Partial<Parameters<typeof startSelfUpdater>[0]> = {}, stopsAt: (line: string) => boolean = () => false,
  ): Promise<{ staged: string[]; errors: string[] }> {
    const staged: string[] = []
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    return new Promise((resolve) => {
      let poller: { stop(): void } | undefined
      const end = (): void => { poller?.stop(); resolve({ staged, errors }) }
      vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
        const line = parts.map(String).join(' ')
        errors.push(line)
        if (stopsAt(line)) end()
      })
      poller = startSelfUpdater({
        currentVersion: '1.0.0', url: 'https://updates.test/metadata.json', key: 'adapter', dir, intervalMs: 10, platform: 'win32',
        ...extra,
        onStaged: (version) => { staged.push(version); end() },
      })
    })
  }

  it('on Windows, stages the manifest\'s inbox.mjs beside cli.js after its canary', async () => {
    serveUpdate(named(inboxSource))
    const cli = installed('9.9.8')
    const { staged } = await update(cli)
    expect(staged).toEqual(['9.9.9'])
    expect(readFileSync(join(cli, '9.9.9', 'inbox.mjs'))).toEqual(inboxSource)
    expect(readFileSync(join(cli, '9.9.9', 'cli.js'))).toEqual(cliSource)
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.9\r\n')
  })

  it('off Windows, never fetches inbox.mjs', async () => {
    const server = serveUpdate(named(inboxSource))
    const dir = tempDir()
    const { staged } = await update(dir, { platform: 'darwin' })
    expect(staged).toEqual(['9.9.9'])
    expect(inboxFetches(server)).toBe(0)
    expect(readdirSync(dir)).not.toContain('inbox.mjs')
  })

  it('still updates from a manifest with no inbox, or one of the wrong shape', async () => {
    for (const inbox of [undefined, 'inbox.mjs', { url: inboxUrl }, { url: inboxUrl, sha256: 7 }]) {
      const shape = String(JSON.stringify(inbox))
      const server = serveUpdate(inbox)
      const cli = installed('9.9.8')
      const { staged } = await update(cli)
      expect(staged, shape).toEqual(['9.9.9'])
      expect(inboxFetches(server), shape).toBe(0)
      expect(readdirSync(join(cli, '9.9.9')).sort(), shape).toEqual(['cli.js', 'notify.mjs', 'package.json'])
    }
  })

  it('refuses a build whose inbox.mjs fails its canary, and stages nothing', async () => {
    const failing = Buffer.from('process.exit(1)\n')
    serveUpdate(named(failing), failing)
    const cli = installed('9.9.8')
    const { staged, errors } = await update(cli, {}, (line) => line.includes('failed its canary'))
    expect(staged).toEqual([])
    expect(errors).toEqual([expect.stringContaining('[update] 9.9.9 failed its canary (inbox.mjs: exit 1) —')])
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.8\r\n')
    expect(existsSync(join(cli, '9.9.9'))).toBe(false)
  })

  it('refuses an inbox.mjs that does not match its manifest', async () => {
    serveUpdate(named(inboxSource), Buffer.from('other bytes'))
    const cli = installed('9.9.8')
    const { staged, errors } = await update(cli, {}, (line) => line.includes('does not match its manifest'))
    expect(staged).toEqual([])
    expect(errors).toEqual([expect.stringContaining('[update] 9.9.9 does not match its manifest (DigestMismatchError) —')])
    expect(readFileSync(join(cli, 'current'), 'utf8')).toBe('9.9.8\r\n')
    expect(existsSync(join(cli, '9.9.9'))).toBe(false)
  })

  it('an inbox.mjs download that fails is a failed check, tried again', async () => {
    const server = serveUpdate(named(inboxSource))
    server.failures = 1
    const cli = installed('9.9.8')
    const { staged, errors } = await update(cli)
    expect(errors).toEqual(['[update] check failed (will retry): Error'])
    expect(staged).toEqual(['9.9.9'])
    expect(inboxFetches(server)).toBe(2)
    expect(readFileSync(join(cli, '9.9.9', 'inbox.mjs'))).toEqual(inboxSource)
  })

  it('downloads again a build whose inbox.mjs changed, whatever else stayed', async () => {
    const server = serveUpdate(named(inboxSource))
    const republished = Buffer.from('console.log(\'{"off":true}\') // published again\n')
    const cli = installed('9.9.8')
    let handovers = 0
    const { staged } = await update(cli, {
      withLock: async (fn) => {
        // The first handover finds the lock busy; meanwhile the release changes inbox.mjs alone.
        if (++handovers === 1) {
          server.inbox = named(republished)
          server.bytes = republished
          throw new SpawnLockBusyError(null)
        }
        return fn()
      },
    })
    expect(staged).toEqual(['9.9.9'])
    expect(inboxFetches(server)).toBe(2)
    expect(readFileSync(join(cli, '9.9.9', 'inbox.mjs'))).toEqual(republished)
  })
})
