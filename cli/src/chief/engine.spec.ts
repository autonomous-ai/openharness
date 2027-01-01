import * as childProcess from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tiedScene } from '../testing/tiedStandIn.js'
import { enginePackage, ensureEngine, openEngine, type EnginePackage } from './engine.js'

vi.mock('node:fs', async (original) => ({ ...await original<typeof import('node:fs')>() }))
vi.mock('node:fs/promises', async (original) => ({ ...await original<typeof import('node:fs/promises')>() }))
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>() }))

// A one-file npm archive. The bytes are never run, and the registry is loopback only.
const shipped = Buffer.from('A new package for the desk.\n')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const integrity = (bytes: Buffer) => 'sha512-' + createHash('sha512').update(bytes).digest('base64')

function archive(bytes: Buffer, name = 'package/claude'): Buffer {
  const header = Buffer.alloc(512)
  header.write(name)
  header.write('0000755\0', 100)
  header.write('0000000\0', 108)
  header.write('0000000\0', 116)
  header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124)
  header.write('00000000000\0', 136)
  header.fill(32, 148, 156)
  header.write('0', 156)
  header.write('ustar\x0000', 257)
  const sum = header.reduce((a, b) => a + b, 0)
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return gzipSync(Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512 + 1024)]))
}

describe('Chief’s own engine', () => {
  let folder: string, server: Server, pkg: EnginePackage, packed: Buffer
  let requests: string[], ranges: Array<string | undefined>, reply: (response: ServerResponse) => void
  const space = async () => 1024 ** 3
  const install = (options: Partial<Parameters<typeof ensureEngine>[2]> = {}) =>
    ensureEngine(folder, pkg, { space, signal: new AbortController().signal, ...options })
  const files = () => readdirSync(join(folder, 'engine'), { recursive: true }).map(String)
  const send = (response: ServerResponse) => response.end(packed)
  /** As npm does: from where it was asked. */
  const sendRest = (response: ServerResponse) => {
    const from = Number(/^bytes=(\d+)-$/.exec(response.req.headers.range ?? '')?.[1] ?? 0)
    response.writeHead(from ? 206 : 200, { 'content-length': packed.length - from, ...(from && { 'content-range': `bytes ${from}-${packed.length - 1}/${packed.length}` }) }).end(packed.subarray(from))
  }
  const part = () => join(folder, 'engine', '2.1.358.part')
  /** Another program in place of the computer's tar. */
  const tarIs = (program: string) => {
    const { spawn } = childProcess
    return vi.spyOn(childProcess, 'spawn').mockImplementation(((file: string, args: string[], options: childProcess.SpawnOptions) => {
      const [run, ...its] = [file, ...args].map((word) => (/[/\\]tar(?:\.exe)?$/.test(word) ? program : word))
      return spawn(run!, its, options)
    }) as typeof childProcess.spawn)
  }

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief engine-'))
    packed = archive(shipped)
    requests = []
    ranges = []
    reply = send
    server = createServer((request, response) => {
      requests.push(request.url!)
      ranges.push(request.headers.range)
      reply(response)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    pkg = {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/package.tgz`,
      version: '2.1.358', binary: 'claude', integrity: integrity(packed), sha256: hash(shipped), bytes: shipped.length,
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    if (server.listening) {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
    rmSync(folder, { recursive: true, force: true })
  })

  it('selects only the eight pinned packages, including musl and the Windows executable', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const arch of ['arm64', 'x64'] as const) {
        for (const musl of platform === 'linux' ? [true, false] : [false]) {
          const name = `claude-code-${platform}-${arch}${musl ? '-musl' : ''}`
          const pin = enginePackage(platform, arch, musl)!
          expect(pin.version).toBe('2.1.358')
          expect(pin.url).toBe(`https://registry.npmjs.org/@anthropic-ai/${name}/-/${name}-${pin.version}.tgz`)
          expect(pin.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/)
          expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/)
          expect(pin.binary).toBe(platform === 'win32' ? 'claude.exe' : 'claude')
        }
      }
    }
    expect(enginePackage('linux', 'ia32', false)).toBeUndefined()
    expect(enginePackage('freebsd', 'x64', false)).toBeUndefined()
  })

  it('does not publish a cut download and starts anew where the registry gives no part', async () => {
    reply = (response) => {
      response.writeHead(200, { 'content-length': packed.length })
      response.write(packed.subarray(0, 20), () => response.destroy())
    }
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    expect(files()).toEqual(['2.1.358.part'])
    reply = send
    const path = await install()
    expect(readFileSync(path)).toEqual(shipped)
    expect(requests).toEqual(['/package.tgz', '/package.tgz'])
  })

  it('goes on where a cut fetch stopped, also after a restart', async () => {
    packed = archive(randomBytes(400_000))
    pkg = { ...pkg, integrity: integrity(packed) }
    reply = (response) => {
      response.writeHead(200, { 'content-length': packed.length })
      response.write(packed.subarray(0, 300_000), () => setTimeout(() => response.destroy(), 50))
    }
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    const had = statSync(part()).size
    expect(had).toBeGreaterThan(0)
    reply = sendRest
    let got = 0
    // The bytes inside are not the pinned ones, which is told only once the whole archive was right.
    await expect(install({ got: (bytes) => { got += bytes } })).rejects.toMatchObject({ kind: 'integrity' })
    expect([ranges, got, files()]).toEqual([[undefined, `bytes=${had}-`], packed.length - had, ['package.tgz']])
  })

  it('takes a part that is whole already, and starts anew after one that is not of this package', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(part(), packed)
    writeFileSync(join(folder, 'engine', '2.1.357.part'), 'of the version before')
    await install()
    expect([requests, files().sort()]).toEqual([[], ['2.1.358', join('2.1.358', 'claude')]])
    rmSync(join(folder, 'engine', '2.1.358'), { recursive: true })
    writeFileSync(part(), 'of something else')
    reply = sendRest
    await expect(install()).rejects.toMatchObject({ kind: 'integrity' })
    expect(files()).toEqual([])
    writeFileSync(part(), Buffer.alloc(packed.length + 9))
    reply = (response) => response.writeHead(416).end()
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    expect(files()).toEqual([])
    reply = sendRest
    expect(readFileSync(await install())).toEqual(shipped)
  })

  it('asks for the whole one where the rest is refused, and keeps the part where that is refused too', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(part(), packed.subarray(0, 20))
    reply = (response) => response.writeHead(403).end('no')
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    expect([ranges, readFileSync(part())]).toEqual([['bytes=20-', undefined], packed.subarray(0, 20)])
    reply = (response) => { if (response.req.headers.range) response.writeHead(403).end('no'); else send(response) }
    expect(readFileSync(await install())).toEqual(shipped)
  })

  it('takes no rest from elsewhere, and starts anew after it', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(part(), packed.subarray(0, 20))
    reply = (response) => response.writeHead(206, { 'content-range': `bytes 2-${packed.length - 1}/${packed.length}` }).end(packed.subarray(2))
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    expect(files()).toEqual([])
    reply = sendRest
    expect(readFileSync(await install())).toEqual(shipped)
    expect(ranges).toEqual(['bytes=20-', undefined])
  })

  it('does not count the look at the part as a line that stands still', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(part(), packed.subarray(0, 20))
    reply = sendRest
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const read = fs.createReadStream
    vi.spyOn(fs, 'createReadStream').mockImplementationOnce((file, options) => {
      vi.advanceTimersByTime(61_000)
      return read(file, options)
    })
    expect(readFileSync(await install())).toEqual(shipped)
    expect(ranges).toEqual(['bytes=20-'])
  })

  it.skipIf(process.platform === 'win32')('writes nothing through a link in the place of the part', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, 'theirs'), 'theirs')
    fs.symlinkSync(join(folder, 'theirs'), part())
    expect(readFileSync(await install())).toEqual(shipped)
    expect(readFileSync(join(folder, 'theirs'), 'utf8')).toBe('theirs')
  })

  it('leaves no part on a disk so full that not even the lock can be written', async () => {
    mkdirSync(join(folder, 'engine'), { recursive: true, mode: 0o700 })
    writeFileSync(part(), packed.subarray(0, 20))
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) })
    await expect(install()).rejects.toMatchObject({ kind: 'disk' })
    expect([requests, files()]).toEqual([[], []])
  })

  // 160 MB in a quarter of an hour is 1.4 Mbit/s: on less it began anew for ever, 9 GB a day.
  it('is not cut by the clock while it moves', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout(ms > 2 * 60_000 ? 60 : ms))
    reply = (response) => {
      response.writeHead(200, { 'content-length': packed.length })
      response.write(packed.subarray(0, 20))
      setTimeout(() => response.end(packed.subarray(20)), 200)
    }
    expect(readFileSync(await install())).toEqual(shipped)
  })

  it('two starts share one download and a later start reads the complete file without the registry', async () => {
    const [one, two] = await Promise.all([install(), install()])
    expect(one).toBe(two)
    expect(one).toBe(join(folder, 'engine', pkg.version, pkg.binary))
    expect(readFileSync(one)).toEqual(shipped)
    if (process.platform !== 'win32') expect(statSync(one).mode & 0o777).toBe(0o700)
    await new Promise<void>((done) => server.close(() => done()))
    expect(await install()).toBe(one)
    expect(requests).toEqual(['/package.tgz'])
    expect(files().sort()).toEqual([pkg.version, join(pkg.version, pkg.binary)])
  })

  it('reads its program through one block of memory, however large it is', async () => {
    const bytes = randomBytes(3 * 1024 * 1024 + 7), file = join(folder, 'engine', pkg.version, pkg.binary)
    pkg = { ...pkg, sha256: hash(bytes), bytes: bytes.length }
    mkdirSync(join(folder, 'engine', pkg.version), { recursive: true, mode: 0o700 })
    writeFileSync(file, bytes)
    const handle = await fsp.open(file), read = vi.spyOn(Object.getPrototypeOf(handle) as typeof handle, 'read')
    await handle.close()
    try {
      expect(await install()).toBe(file)
      expect(new Set(read.mock.calls.map(([block]) => block)).size).toBe(1)
    } finally { read.mockRestore() }
    expect(requests).toEqual([])
  })

  it('extracts the Windows file as binary bytes, even across a stream boundary', async () => {
    const bytes = Buffer.alloc(128 * 1024 + 5)
    bytes.fill(Buffer.from([0, 10, 13, 26, 255]))
    packed = archive(bytes, 'package/claude.exe')
    pkg = { ...pkg, binary: 'claude.exe', integrity: integrity(packed), bytes: bytes.length, sha256: hash(bytes) }
    const file = await install()
    expect(readFileSync(file)).toEqual(bytes)
  })

  it('rejects a matching archive with no executable at the expected path', async () => {
    packed = archive(shipped, 'package/other')
    pkg.integrity = integrity(packed)
    await expect(install()).rejects.toMatchObject({ kind: 'unavailable' })
    expect(files()).toEqual(['package.tgz'])
  })

  it('rejects changed package bytes even when the executable inside is the expected one', async () => {
    const changed = Buffer.from(packed)
    changed[4] ^= 1
    reply = (response) => response.end(changed)
    await expect(install()).rejects.toMatchObject({ kind: 'integrity' })
    expect(files()).toEqual([])
  })

  it('also verifies the binary before publishing it, even where the archive matches', async () => {
    packed = archive(Buffer.alloc(shipped.length, 65))
    pkg.integrity = integrity(packed)
    await expect(install()).rejects.toMatchObject({ kind: 'integrity' })
    expect(files()).toEqual(['package.tgz'])
  })

  it('never reuses a changed file of the same size and repairs it from the pinned package', async () => {
    const path = await install()
    writeFileSync(path, Buffer.alloc(shipped.length, 65))
    expect(await install()).toBe(path)
    expect(readFileSync(path)).toEqual(shipped)
    expect(requests).toHaveLength(2)
  })

  it('checks free space before asking for the package', async () => {
    await expect(install({ space: async () => 0 })).rejects.toMatchObject({ kind: 'disk' })
    expect(requests).toHaveLength(0)
    expect(files()).toEqual([])
  })

  it('keeps the old version when the disk fills after the check, during a write', async () => {
    const previous = await install()
    pkg.version = '2.1.359'
    const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    vi.spyOn(fs, 'createWriteStream').mockImplementationOnce(() =>
      new Writable({ write(_chunk, _encoding, done) { done(full) } }) as ReturnType<typeof fs.createWriteStream>)
    await expect(install()).rejects.toMatchObject({ kind: 'disk' })
    expect(readFileSync(previous)).toEqual(shipped)
    expect(existsSync(join(folder, 'engine', pkg.version))).toBe(false)
    expect(requests).toHaveLength(2)
    expect(files().sort()).toEqual(['2.1.358', join('2.1.358', 'claude')])
  })

  it('recovers a staging folder left by a stopped process and does not follow a redirect', async () => {
    const stage = join(folder, 'engine', '.incoming')
    mkdirSync(stage, { recursive: true, mode: 0o700 })
    writeFileSync(join(stage, 'claude'), shipped)
    reply = (response) => response.writeHead(302, { location: '/elsewhere' }).end()
    await expect(install()).rejects.toMatchObject({ kind: 'network' })
    expect(requests).toEqual(['/package.tgz'])
    expect(files()).toEqual([])
  })

  it('aborts a partial fetch on shutdown and leaves no stage for the next start', async () => {
    const stop = new AbortController()
    let began!: () => void
    const started = new Promise<void>((done) => { began = done })
    reply = (response) => {
      response.writeHead(200, { 'content-length': packed.length })
      response.write(packed.subarray(0, 20), began)
    }
    const pending = install({ signal: stop.signal })
    await started
    stop.abort()
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
    expect(files().filter((name) => name !== '2.1.358.part')).toEqual([])
  })

  it('waits for extraction to stop before it removes the stage', async () => {
    const stop = new AbortController()
    const original = fs.createWriteStream
    vi.spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
      const output = original(file, options)
      if (String(file).endsWith('claude')) output.once('open', () => stop.abort())
      return output
    })
    await expect(install({ signal: stop.signal })).rejects.toMatchObject({ kind: 'cancelled' })
    expect(files()).toEqual(['package.tgz'])
  })

  it('is looked for at each start, and told to be absent only where it has to be fetched', async () => {
    const absent = vi.fn(), seen: string[] = []
    for (let i = 0; i < 2; i++) {
      const engine = openEngine({ folder, log: () => {}, package: pkg })
      seen.push(engine.status())
      void engine.absent.then(() => absent(engine.status()))
      engine.start()
      await engine.ready
      await vi.waitFor(() => expect(engine.status()).toBe('ready'))
      await engine.close()
    }
    expect(seen).toEqual(['checking', 'checking'])
    expect(absent.mock.calls).toEqual([['preparing']])
  })

  it('tells that it is absent where the look for it failed', async () => {
    const engine = openEngine({ folder, log: () => {}, install: async () => { throw Object.assign(new Error('no'), { kind: 'unavailable' }) } })
    try {
      engine.start()
      await engine.absent
      expect(engine.status()).toBe('unavailable')
    } finally { await engine.close() }
  })

  it('starts only on demand and ignores an install that finishes after shutdown', async () => {
    let ready!: (file: string) => void
    const install = vi.fn(() => new Promise<string>((done) => { ready = done }))
    const engine = openEngine({ folder, log: () => {}, install })
    expect(install).not.toHaveBeenCalled()
    engine.start()
    expect(install).toHaveBeenCalledTimes(1)
    const stopped = engine.close()
    ready(join(folder, 'late'))
    await stopped
    expect(engine.file()).toBeUndefined()
  })

  it('keeps the previous version until the new one is ready to use', async () => {
    const previous = await install()
    pkg.version = '2.1.359'
    const next = await install()
    expect(readFileSync(previous)).toEqual(shipped)
    expect(readFileSync(next)).toEqual(shipped)
    expect(requests).toHaveLength(2)
  })

  it('keeps a pinned previous version until the new one answers and its last user leaves', async () => {
    const fetchFrom = fetch
    const registry = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (url !== pkg.url) throw new Error('outside the fixture')
      return fetchFrom(url, init)
    })
    const old = await install()
    const previous = { ...pkg }
    pkg = { ...pkg, version: '2.1.359', previous }
    let sendNew!: () => void
    reply = (response) => { sendNew = () => send(response) }
    const engine = openEngine({ folder, log: () => {}, package: pkg })
    try {
      engine.start()
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      expect(engine.file()).toBe(old)
      const leave = engine.using(old)
      sendNew()
      await vi.waitFor(() => expect(engine.status()).toBe('ready'))
      const current = engine.file()!
      expect(current).toBe(join(folder, 'engine', pkg.version, pkg.binary))
      const done = engine.using(current)
      expect(existsSync(old)).toBe(true)
      leave.close()
      expect(existsSync(old)).toBe(true)
      done.answered()
      await vi.waitFor(() => expect(existsSync(old)).toBe(false))
      expect(readFileSync(current)).toEqual(shipped)
      done.close()
    } finally { sendNew?.(); await engine.close(); registry.mockRestore() }
  })

  it('leaves no other version once this one has answered, also one that no release names any more', async () => {
    const engineFolder = join(folder, 'engine')
    for (const version of ['2.1.100', '2.1.400']) {
      mkdirSync(join(engineFolder, version), { recursive: true, mode: 0o700 })
      writeFileSync(join(engineFolder, version, 'claude'), shipped)
    }
    const engine = openEngine({ folder, log: () => {}, package: pkg })
    try {
      engine.start()
      await vi.waitFor(() => expect(engine.status()).toBe('ready'))
      expect(readdirSync(engineFolder).sort()).toEqual(['2.1.100', '2.1.358', '2.1.400'])
      engine.using(engine.file()!).answered()
      await vi.waitFor(() => expect(readdirSync(engineFolder)).toEqual(['2.1.358']))
    } finally { await engine.close() }
  })

  // Windows holds a program that still runs, or that a scanner reads.
  it('takes the earlier version away later where it is still held as the new one has answered', async () => {
    const old = await install(), previous = { ...pkg }
    pkg = { ...pkg, version: '2.1.359', previous }
    const current = await install()
    const remove = fsp.rm
    let held = true
    const tries = vi.spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
      if (held && String(path).endsWith(previous.version)) throw Object.assign(new Error('held'), { code: 'EBUSY' })
      return remove(path, options)
    })
    const said: string[] = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const engine = openEngine({ folder, log: (line) => said.push(line), package: pkg })
    try {
      engine.start()
      await vi.waitFor(() => expect(engine.status()).toBe('ready'))
      engine.using(current).answered()
      await vi.waitFor(() => expect(said.join()).toContain('could not be removed'))
      expect(existsSync(old)).toBe(true)
      held = false
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(existsSync(old)).toBe(false))
      const before = tries.mock.calls.length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(tries.mock.calls).toHaveLength(before)
    } finally { await engine.close() }
  })

  it('takes the others away where one of them is held', async () => {
    const root = join(folder, 'engine')
    for (const version of ['2.1.100', '2.1.200']) mkdirSync(join(root, version), { recursive: true, mode: 0o700 })
    const remove = fsp.rm
    vi.spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
      if (String(path).endsWith('2.1.100')) throw Object.assign(new Error('held'), { code: 'EBUSY' })
      return remove(path, options)
    })
    const said: string[] = [], engine = openEngine({ folder, log: (line) => said.push(line), package: pkg })
    try {
      engine.start()
      await vi.waitFor(() => expect(engine.status()).toBe('ready'))
      engine.using(engine.file()!).answered()
      await vi.waitFor(() => expect(said.join()).toContain('could not be removed'))
      expect(readdirSync(root).sort()).toEqual(['2.1.100', '2.1.358'])
    } finally { await engine.close() }
  })

  it('fetches a package once, however often what comes after it fails', async () => {
    const started = tarIs(join(folder, 'no tar'))
    for (let i = 0; i < 2; i++) await expect(install()).rejects.toMatchObject({ kind: 'unavailable' })
    expect([requests.length, files()]).toEqual([1, ['package.tgz']])
    started.mockRestore()
    expect(readFileSync(await install())).toEqual(shipped)
    expect([requests.length, files().sort()]).toEqual([1, ['2.1.358', join('2.1.358', 'claude')]])
  })

  // Windows' tar reads what it is given in the computer's code page: C:\Users\Của tôi was "C?a t?i", and nothing was ever installed there.
  it('names no folder to tar, whose letters it may not read', async () => {
    const started = vi.spyOn(childProcess, 'spawn'), home = join(folder, 'của tôi 田中')
    const file = await ensureEngine(home, pkg, { signal: new AbortController().signal, space })
    expect(readFileSync(file)).toEqual(shipped)
    const [, args, options] = started.mock.calls[0]!
    expect([args.join(' '), options?.cwd]).toEqual([`-xzOf package.tgz package/${pkg.binary}`, join(home, 'engine')])
  })

  it('needs no room for the one it kept, and leaves it on no full disk', async () => {
    const started = tarIs(join(folder, 'no tar'))
    const room = (free: number) => ensureEngine(folder, pkg, { signal: new AbortController().signal, space: async () => free })
    await expect(install()).rejects.toMatchObject({ kind: 'unavailable' })
    await expect(room(pkg.bytes)).rejects.toMatchObject({ kind: 'unavailable' })
    expect([requests.length, files()]).toEqual([1, ['package.tgz']])
    await expect(room(pkg.bytes - 1)).rejects.toMatchObject({ kind: 'disk' })
    expect([requests.length, files()]).toEqual([1, []])
    started.mockRestore()
  })

  it('fetches it again where the one it kept is not the pinned one, or the disk was full', async () => {
    const started = tarIs(join(folder, 'no tar'))
    await expect(install()).rejects.toMatchObject({ kind: 'unavailable' })
    writeFileSync(join(folder, 'engine', 'package.tgz'), 'changed')
    started.mockImplementation(() => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
    await expect(install()).rejects.toMatchObject({ kind: 'disk' })
    expect([requests.length, files()]).toEqual([2, []])
  })

  it.skipIf(process.platform === 'win32')('unpacks with the tar of Alpine, and fetches nothing where there is none', async () => {
    const real = fs.existsSync
    let hasTar = true
    vi.spyOn(fs, 'existsSync').mockImplementation((path) => String(path).endsWith('/bin/tar') ? hasTar && path === '/bin/tar' : real(path))
    const started = tarIs('/usr/bin/tar')
    await install()
    expect(started.mock.calls[0]![0]).toBe('/bin/tar')
    hasTar = false
    pkg.version = '2.1.359'
    await expect(install()).rejects.toMatchObject({ kind: 'unavailable' })
    expect(requests).toHaveLength(1)
  })

  // Alpine's tar waits at its end for every child it has, and the watcher of a tie is one: 120 s with a core busy, at every try (2026-12-31).
  it.skipIf(process.platform === 'win32')('unpacks with a tar that waits for all its children', async () => {
    const waits = join(folder, 'waits')
    writeFileSync(waits, "#!/usr/bin/perl\nsystem('/usr/bin/tar', @ARGV); my $code = $? >> 8; 1 while wait() > 0; exit $code;\n", { mode: 0o755 })
    tarIs(waits)
    expect(readFileSync(await install({ signal: AbortSignal.timeout(8_000) }))).toEqual(shipped)
  }, 15_000)

  it.skipIf(process.platform === 'win32')('leaves no tar behind when Chief is killed as it unpacks', async () => {
    const bytes = Buffer.alloc(8 * 1024 ** 2), scene = tiedScene()
    packed = archive(bytes)
    pkg = { ...pkg, integrity: integrity(packed), sha256: hash(bytes), bytes: bytes.length }
    // Its output is not read there, so it cannot end by itself.
    await scene.endsWithItsProcess(`import childProcess from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
const { spawn } = childProcess
childProcess.spawn = (...given) => {
  const child = spawn(...given)
  Object.defineProperty(child, 'stdout', { value: new PassThrough() })
  setTimeout(() => appendFileSync(${JSON.stringify(scene.log)}, child.pid + '\\n'), 300)
  return child
}
syncBuiltinESMExports()
const { ensureEngine } = await import(${JSON.stringify(new URL('./engine.ts', import.meta.url).href)})
void ensureEngine(${JSON.stringify(folder)}, ${JSON.stringify(pkg)}, { signal: new AbortController().signal, space: async () => 1024 ** 3 })`)
  }, 90_000)

  it('never serves a changed previous version even with a new fetch in flight', async () => {
    const fetchFrom = fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (url !== pkg.url) throw new Error('outside the fixture')
      return fetchFrom(url, init)
    })
    const old = await install()
    writeFileSync(old, Buffer.alloc(shipped.length, 1))
    pkg = { ...pkg, version: '2.1.359', previous: { ...pkg } }
    reply = () => {}
    const engine = openEngine({ folder, log: () => {}, package: pkg })
    try {
      engine.start()
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      expect(engine.file()).toBeUndefined()
    } finally { await engine.close() }
  })

  it('does not retry after a successful second attempt', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const file = join(folder, 'ready')
    const install = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error('full'), { kind: 'disk' }))
      .mockResolvedValue(file)
    const engine = openEngine({ folder, log: () => {}, install })
    try {
      engine.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(engine.status()).toBe('disk')
      expect(engine.file()).toBeUndefined()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(engine.file()).toBe(file)
      expect(engine.status()).toBe('ready')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(install).toHaveBeenCalledTimes(2)
    } finally { await engine.close() }
  })

  // What the registry gives stays what it is: fetched every ten minutes it was 20 GB a day.
  it('rests for a day after three packages that were not the pinned one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let kind = 'integrity', during: string | undefined
    const install = vi.fn(async (): Promise<string> => { during = engine.status(); throw Object.assign(new Error('wrong'), { kind }) })
    const engine = openEngine({ folder, log: () => {}, install })
    try {
      engine.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect([install.mock.calls.length, engine.status()]).toEqual([2, 'integrity'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect([install.mock.calls.length, engine.status()]).toEqual([3, 'resting'])
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 - 1)
      expect(install).toHaveBeenCalledTimes(3)
      kind = 'network'
      await vi.advanceTimersByTimeAsync(1)
      // It is tried again: no word of tomorrow while that goes on.
      expect([install.mock.calls.length, during]).toEqual([4, 'preparing'])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(install).toHaveBeenCalledTimes(5)
    } finally { await engine.close() }
  })

  it('goes on soon after a fetch that moved, and rests for a day once 600 MB of them came to nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const install = vi.fn(async (_signal: AbortSignal, got: (bytes: number) => void): Promise<string> => { got(100 * 1024 ** 2); throw Object.assign(new Error('cut'), { kind: 'network' }) })
    const engine = openEngine({ folder, log: () => {}, install })
    try {
      engine.start()
      await vi.advanceTimersByTimeAsync(4 * 5_000)
      expect([install.mock.calls.length, engine.status()]).toEqual([5, 'network'])
      await vi.advanceTimersByTimeAsync(5_000)
      expect([install.mock.calls.length, engine.status()]).toEqual([6, 'resting'])
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 - 1)
      expect(install).toHaveBeenCalledTimes(6)
      await vi.advanceTimersByTimeAsync(1 + 5_000)
      expect([install.mock.calls.length, engine.status()]).toEqual([8, 'network'])
    } finally { await engine.close() }
  })

  it('backs off after a cut, makes one retry for two starts and stops scheduling on close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const attempts: number[] = []
    const engine = openEngine({ folder, log: () => {}, install: async () => {
      attempts.push(Date.now())
      throw Object.assign(new Error('offline'), { kind: 'network' })
    } })
    try {
      engine.start()
      engine.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toHaveLength(1)
      expect(engine.status()).toBe('network')
      await vi.advanceTimersByTimeAsync(4_999)
      expect(attempts).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(attempts).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts).toHaveLength(3)
    } finally { await engine.close() }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempts).toHaveLength(3)
  })
})
