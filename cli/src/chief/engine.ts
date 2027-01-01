/** One private installation per Chief. Only the verified executable is published. */
import { createHash, type Hash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, lstat, open as openFile, readdir, rename, rm, statfs } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { withFileLock } from '../lib/fileLock.js'
import { errorKind } from '../lib/log.js'
import { secureStateDirectory } from '../lib/secureState.js'
import { systemProgram } from '../lib/windows/powershell.js'
import { enginePackage, type EnginePackage } from './enginePackage.js'
import type { Log } from './types.js'

export { enginePackage, type EnginePackage } from './enginePackage.js'

const MAX_ARCHIVE = 200 * 1024 ** 2
/** A fetch that moves is not cut, however slow: at 1 Mbit/s it takes 21 minutes. */
const IDLE_MS = 60_000
const UNPACK_MS = 2 * 60_000
/** Another process that has the folder is waited for so long, then tried again. */
const LOCK_MS = 17 * 60_000
const RETRY_MS = [5_000, 10_000, 20_000, 30_000, 60_000, 120_000, 300_000, 600_000]
/** The pin and the registry disagree: no wait of minutes mends that, and each try is the whole package again. */
const WRONG = 3, REST_MS = 24 * 60 * 60_000
/** Fetched for nothing, it rests as long. After so much of a fetch the line is there, and it goes on soon. */
const MOST_FETCHED = 3 * MAX_ARCHIVE, MOVED = 1024 ** 2
/** Windows holds a program for as long as anything runs or reads it. */
const HELD_MS = 60_000

type Failure = 'network' | 'disk' | 'integrity' | 'cancelled' | 'unavailable'
class InstallFailed extends Error {
  constructor(readonly kind: Failure) { super(kind) }
}

function failure(error: unknown, signal: AbortSignal): InstallFailed {
  if (signal.aborted) return new InstallFailed('cancelled')
  if (error instanceof InstallFailed) return error
  const code = (error as NodeJS.ErrnoException)?.code
  return new InstallFailed(code === 'ENOSPC' || code === 'EDQUOT' ? 'disk' : 'unavailable')
}

export async function localPackage(): Promise<EnginePackage> {
  const { platform, arch } = process
  const musl = platform === 'linux' && !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime
  // An Intel Node under Rosetta needs the native binary. The Intel build needs AVX.
  const translated = platform === 'darwin' && arch === 'x64' && await promisify(execFile)(
    '/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { timeout: 2_000 },
  ).then(({ stdout }) => stdout.trim() === '1', () => false)
  const pkg = enginePackage(platform, translated ? 'arm64' : arch, musl)
  if (!pkg) throw new InstallFailed('unavailable')
  return pkg
}

async function free(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder)
  return bavail * bsize
}

/** An old file of the right length can still have different bytes. A link is never a binary. */
async function verified(file: string, pkg: Pick<EnginePackage, 'sha256' | 'bytes'>, signal: AbortSignal): Promise<boolean> {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!info?.isFile() || info.size !== pkg.bytes) return false
  return (await hashed(file, 'sha256', signal)).toString('hex') === pkg.sha256
}

async function isPinned(archive: string, pkg: EnginePackage, signal: AbortSignal): Promise<boolean> {
  if (!await lstat(archive).then((info) => info.isFile(), () => false)) return false
  return 'sha512-' + (await hashed(archive, 'sha512', signal)).toString('base64') === pkg.integrity
}

async function hashed(file: string, how: 'sha256' | 'sha512', signal: AbortSignal): Promise<Buffer> {
  const hash = createHash(how)
  // One block for all of it: a stream takes a new one for each 64 KB, and of its 340 MB Chief kept 71 for nothing (2027-01-01).
  const handle = await openFile(file), block = Buffer.allocUnsafeSlow(256 * 1024)
  try {
    for (let read; (read = (await handle.read(block, 0, block.length)).bytesRead) > 0;) { signal.throwIfAborted(); hash.update(block.subarray(0, read)) }
  } finally { await handle.close() }
  return hash.digest()
}

/** The archive into [part], from where an earlier fetch of it stopped. What is there after a cut stays, for the next one. */
async function download(pkg: EnginePackage, part: string, signal: AbortSignal, got: (bytes: number) => void): Promise<void> {
  const stop = new AbortController(), until = AbortSignal.any([signal, stop.signal])
  let idle: NodeJS.Timeout | undefined
  const isWhole = (hash: Hash): boolean => 'sha512-' + hash.copy().digest('base64') === pkg.integrity
  const none = () => rm(part, { force: true, maxRetries: 3, retryDelay: 50 })
  try {
    let hash = createHash('sha512'), bytes = 0
    if (await lstat(part).then((info) => info.isFile(), () => false)) {
      for await (const chunk of createReadStream(part, { signal }) as AsyncIterable<Buffer>) { hash.update(chunk); bytes += chunk.length }
      if (isWhole(hash)) return
    } else await none() // a link in its place would be written through
    // Only now: a slow disk is no line that stands still.
    const waits = idle = setTimeout(() => stop.abort(), IDLE_MS)
    const ask = (from: number) => fetch(pkg.url, { redirect: 'error', signal: until, headers: { 'accept-encoding': 'identity', ...(from > 0 && { range: `bytes=${from}-` }) } })
    let response = await ask(bytes)
    // It may be only the rest that is refused. The part stays until the whole one comes.
    if (bytes > 0 && response.status >= 400) {
      await response.body?.cancel()
      response = await ask(0)
    }
    const goesOn = response.status === 206 && response.headers.get('content-range')?.startsWith(`bytes ${bytes}-`) === true
    if ((response.status !== 200 && !goesOn) || !response.body) {
      // What is there is no part of it.
      if (response.status === 206 || response.status === 416) await none()
      throw new InstallFailed('network')
    }
    if (!goesOn) { hash = createHash('sha512'); bytes = 0 }
    const length = Number(response.headers.get('content-length')), expected = length && bytes + length
    if (expected > MAX_ARCHIVE) throw new InstallFailed('integrity')
    // not a state file: a private part of the archive, which is read whole and checked before it is used
    const out = createWriteStream(part, { flags: goesOn ? 'a' : 'w', mode: 0o600 })
    await pipeline(response.body, async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        waits.refresh()
        bytes += chunk.length
        got(chunk.length)
        if (bytes > MAX_ARCHIVE) throw new InstallFailed('integrity')
        hash.update(chunk)
        yield chunk
      }
    }, out, { signal: until })
    if (expected && bytes !== expected) throw new InstallFailed('network')
    if (!isWhole(hash)) throw new InstallFailed('integrity')
  } catch (error) {
    stop.abort()
    if (error instanceof InstallFailed) {
      if (error.kind === 'integrity') await none()
      throw error
    }
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOSPC' || code === 'EDQUOT') throw new InstallFailed('disk')
    throw new InstallFailed('network')
  } finally {
    clearTimeout(idle)
  }
}

/** Only after the archive matches its pin. Send one named entry to stdout so even a tar
 *  with links or other paths cannot write a file by a name of its own. */
async function unpack(tar: string, archive: string, file: string, pkg: EnginePackage, signal: AbortSignal): Promise<void> {
  const until = AbortSignal.any([signal, AbortSignal.timeout(UNPACK_MS)])
  // In its folder and by its bare name: Windows' tar loses the letters of a path that are not in the computer's code page.
  // Not tied (lib/tied.ts): the tie's watcher is a child of the command, and Alpine's tar waits at its end for every child it has.
  // It ends with Chief all the same: what it writes to is gone then.
  const child = spawn(tar, ['-xzOf', basename(archive), 'package/' + pkg.binary], {
    cwd: dirname(archive), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: {},
  })
  const abort = () => { child.kill() }
  until.addEventListener('abort', abort, { once: true })
  const ended = new Promise<boolean>((done) => {
    // On a failed start, close still follows error. Wait for the pipes to be closed before removing the stage.
    child.once('error', () => {})
    child.once('close', (code) => done(code === 0))
  })
  try {
    if (!child.stdout) throw new InstallFailed('unavailable')
    // not a state file: only this new, private file is written, never the live executable
    const out = createWriteStream(file, { flags: 'wx', mode: 0o600 })
    await pipeline(child.stdout, async function* (chunks: AsyncIterable<Uint8Array>) {
      let bytes = 0
      for await (const chunk of chunks) {
        bytes += chunk.length
        if (bytes > pkg.bytes) throw new InstallFailed('integrity')
        yield chunk
      }
    }, out, { signal: until })
    // The archive is the pinned one by now: a tar that fails says something of this computer, and is tried again.
    if (!await ended) throw new InstallFailed('unavailable')
    if (!await verified(file, pkg, until)) throw new InstallFailed('integrity')
  } finally {
    until.removeEventListener('abort', abort)
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await ended
  }
}

interface InstallOptions {
  signal: AbortSignal
  space?: (folder: string) => Promise<number>
  previous?: (file: string) => void
  /** It is not here, or not whole: it has to be fetched. */
  absent?: () => void
  /** So many bytes came of the fetch. */
  got?: (bytes: number) => void
}

/** Keep the other version intact until the sessions using it have ended. The lock also
 *  covers a second start on the same computer and cleanup after a process was killed. */
export async function ensureEngine(folder: string, pkg: EnginePackage, { signal, space = free, previous, absent, got = () => {} }: InstallOptions): Promise<string> {
  const root = join(folder, 'engine'), stage = join(root, '.incoming')
  // Kept while it is not unpacked yet: it is the pinned one, and 160 MB.
  const archive = join(root, 'package.tgz'), part = join(root, `${pkg.version}.part`)
  const forget = async (): Promise<void> => { for (const file of [archive, part]) await rm(file, { force: true, maxRetries: 3, retryDelay: 50 }) }
  const dest = join(root, pkg.version), file = join(dest, pkg.binary)
  const clear = () => rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  let isLocked = false
  try {
    signal.throwIfAborted()
    secureStateDirectory(root)
    return await withFileLock(join(root, 'install.lock'), async () => {
      isLocked = true
      signal.throwIfAborted()
      await clear()
      for (const name of await readdir(root)) if (name.endsWith('.part') && join(root, name) !== part) await rm(join(root, name), { force: true, maxRetries: 3, retryDelay: 50 })
      const installed = await lstat(dest).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (installed?.isDirectory()) {
        secureStateDirectory(dest, false)
        if (await verified(file, pkg, signal)) {
          await forget()
          return file
        }
      }
      if (previous && pkg.previous && pkg.previous.version !== pkg.version) {
        const old = join(root, pkg.previous.version, pkg.binary)
        if (await lstat(dirname(old)).then((info) => info.isDirectory(), () => false) && await verified(old, pkg.previous, signal)) previous(old)
      }
      absent?.()
      const isKept = await isPinned(archive, pkg, signal)
      const has = await lstat(part).then((info) => info.size, () => 0)
      if (await space(root) < pkg.bytes + (isKept ? 0 : MAX_ARCHIVE - has)) {
        await forget()
        throw new InstallFailed('disk')
      }
      // Before the fetch, which is for nothing without it. Alpine has it in /bin alone.
      const tar = process.platform === 'win32' ? systemProgram('tar.exe') : ['/usr/bin/tar', '/bin/tar'].find((path) => existsSync(path))
      if (!tar) throw new InstallFailed('unavailable')
      secureStateDirectory(stage)
      try {
        const binary = join(stage, pkg.binary)
        if (!isKept) {
          await download(pkg, part, signal, got)
          await rename(part, archive)
        }
        await unpack(tar, archive, binary, pkg, signal)
        if (process.platform !== 'win32') await chmod(binary, 0o700)
        signal.throwIfAborted()
        await rm(dest, { recursive: true, force: true })
        await rename(stage, dest)
        await forget()
        return file
      } catch (error) {
        if (failure(error, signal).kind === 'disk') await forget()
        throw error
      } finally { await clear() }
    }, { waitMs: LOCK_MS, stepMs: 250 })
  } catch (error) {
    const failed = failure(error, signal)
    // Too full for the lock itself, which nobody else has then.
    if (failed.kind === 'disk' && !isLocked) await forget()
    throw failed
  }
}

/** `checking`: whether it is here is not known yet. `resting`: three packages were not the pinned one, or 600 MB came to nothing, and it is tried again in a day. */
export type EngineStatus = 'checking' | 'preparing' | 'ready' | 'resting' | Failure

/** One owner for all three minds. A Pro here starts it, and one at another computer where this one thinks.
 *  The caller may keep listening while an attempt is in flight. */
export function openEngine({ folder, log, package: pinned, install }: {
  folder: string
  log: Log
  package?: EnginePackage
  install?: (signal: AbortSignal, got: (bytes: number) => void) => Promise<string>
}) {
  const stop = new AbortController()
  let state: EngineStatus = 'checking', file: string | undefined
  let release!: () => void, isAbsent!: () => void
  const ready = new Promise<void>((done) => { release = done }), absent = new Promise<void>((done) => { isAbsent = done })
  let pending: Promise<void> | undefined, timer: NodeJS.Timeout | undefined, tries = 0, wrong = 0
  let previous: string | undefined, retiring: Promise<void> | undefined, held: NodeJS.Timeout | undefined, taken = false, isAlone = false
  let users = 0, fetched = 0
  const got = (bytes: number): void => { fetched += bytes }
  const fetchOne = async (signal: AbortSignal): Promise<string> => {
    const pkg = pinned ?? await localPackage()
    if (pkg.previous && pkg.previous.version !== pkg.version) previous = join(folder, 'engine', pkg.previous.version, pkg.binary)
    return ensureEngine(folder, pkg, { signal, got, previous: (old) => {
      if (!signal.aborted) { file = old; release() }
    }, absent: () => {
      if (state === 'checking') state = 'preparing'
      isAbsent()
    } })
  }
  // Chief holds the account folder for its lifetime. A new session must have taken the new
  // file and all children using the earlier one must have exited before it can be removed. With it
  // goes every other one: who skipped a release has one that no pin names.
  const removeOthers = async (): Promise<void> => {
    const root = join(folder, 'engine'), own = basename(dirname(file!))
    const others = (await readdir(root, { withFileTypes: true })).filter((one) => one.isDirectory() && !one.name.startsWith('.') && one.name !== own)
    // One that is held keeps no other.
    const gone = await Promise.allSettled(others.map((one) => rm(join(root, one.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })))
    for (const one of gone) if (one.status === 'rejected') throw one.reason
  }
  const retire = () => {
    if (isAlone || !taken || retiring || users || stop.signal.aborted) return
    clearTimeout(held)
    retiring = removeOthers().then(() => { isAlone = true }, (error: unknown) => {
      if (!held) log(`[chief] earlier engine could not be removed yet, tried again each minute · ${errorKind(error)}`)
      held = setTimeout(retire, HELD_MS)
      held.unref()
    }).finally(() => { retiring = undefined })
  }
  const start = (): void => {
    if (pending || timer || state === 'ready' || stop.signal.aborted) return
    // Its day is over, and it is fetched again.
    if (state === 'resting') state = 'preparing'
    const before = fetched
    pending = (install ?? fetchOne)(stop.signal, got).then((path) => {
      if (stop.signal.aborted) return
      file = path
      state = 'ready'
      release()
      log('[chief] engine ready')
    }, (error: unknown) => {
      if (stop.signal.aborted) return
      state = (error as InstallFailed)?.kind ?? 'unavailable'
      isAbsent()
      if (fetched - before >= MOVED) tries = 0
      if ((state === 'integrity' && ++wrong >= WRONG) || fetched >= MOST_FETCHED) { state = 'resting'; fetched = 0 }
      const wait = state === 'resting' ? REST_MS : RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]!
      log(`[chief] engine: ${state}, retry in ${wait / 1000} s`)
      timer = setTimeout(() => { timer = undefined; start() }, wait)
      timer.unref()
    }).finally(() => { pending = undefined })
  }
  return {
    start,
    /** Once it is known that it has to be fetched, or could not be looked for. */
    absent,
    ready,
    status: () => state,
    file: () => file,
    using(path: string) {
      const old = path === previous
      if (old) users++
      return {
        answered() {
          if (path === file && state === 'ready') { taken = true; retire() }
        },
        close() {
          if (old) { users--; retire() }
        },
      }
    },
    async close() {
      stop.abort()
      release()
      clearTimeout(timer)
      await pending
      await retiring
      clearTimeout(held)
    },
  }
}
