import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createHarnessStorageReader, parseProcessGpuMemory, parseProcessGpuUsage, parseProcessIo } from './harnessTelemetry.js'

/** Computers that do not answer, every folder on them as the folder check says (lib/folderCheck.ts), and every path
 *  resolved: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const resolved = vi.hoisted((): string[] => [])
vi.mock('./folderCheck.js', async (real) => {
  const actual = await real<typeof import('./folderCheck.js')>()
  return { ...actual, checkFolder: async (path: string) => [...dead].some((host) => path.includes(host)) ? 'not-answering' as const : actual.checkFolder(path) }
})
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return { ...actual, realpath: (path: string) => { resolved.push(path); return actual.realpath(path) } }
})
/** Every folder `du` was asked to measure, each 4 KiB: no real one runs. */
const measured = vi.hoisted((): string[] => [])
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>()
  const execFile = (file: string, args: readonly string[], options: object, done: (error: null, out: { stdout: string }) => void) => {
    if (file !== 'du') return actual.execFile(file, args, options, done as never)
    measured.push(args.at(-1)!)
    done(null, { stdout: `4\t${args.at(-1)}\n` })
  }
  return { ...actual, execFile }
})

it('keeps Linux physical I/O distinct from logical byte counts, preserving zero and unknown', () => {
  expect(parseProcessIo('rchar: 99999\nwchar: 50000\nread_bytes: 0\nwrite_bytes: 8192\n')).toEqual({ readBytes: 0, writeBytes: 8192 })
  expect(parseProcessIo('read_bytes: -1\nwrite_bytes: 999999999999999999999')).toEqual({ readBytes: null, writeBytes: null })
})
it('counts multi-GPU allocations once per device and never substitutes GPU capacity', () => {
  const memory = parseProcessGpuMemory('10, GPU-one, 200\n10, GPU-one, 200\n10, GPU-two, 300\n20, GPU-one, [N/A]\n30, GPU-one, 0')
  expect(memory.get(10)).toBe(500 * 1024 ** 2)
  expect(memory.get(20)).toBeNull()
  expect(memory.get(30)).toBe(0)
  expect(memory.has(40)).toBe(false)
})
it('reads per-process GPU compute utilization by header, not device-level utilization', () => {
  const result = parseProcessGpuUsage('# gpu pid type sm mem enc dec command\n# Idx # C/G % % % % name\n0 10 C 25 90 0 0 python\n1 10 C 40 10 0 0 python\n0 20 C - - - - model\n0 30 C 0 0 0 0 model')
  expect([...result]).toEqual([[10, 65], [20, null], [30, 0]])
  expect(parseProcessGpuUsage('unavailable').size).toBe(0)
})
it('resolves and measures no workspace on a computer that does not answer (Windows), and keeps it as it was saved', async () => {
  // Harness Monitor reads every agent's workspace at once, and measures each every minute: on Windows in the core's
  // process, where a realpath of a share whose computer does not answer holds a pool thread for 43 s.
  const here = mkdtempSync(join(tmpdir(), 'telemetry-'))
  dead.add('192.0.2.1')
  try {
    const read = createHarnessStorageReader()
    const rows = [{ agentId: 'a', cwd: '//192.0.2.1/x/p' }, { agentId: 'b', cwd: here }]
    expect((await read(rows)).get('a')).toMatchObject({ workspacePath: '//192.0.2.1/x/p' })
    await vi.waitFor(() => expect(measured).toHaveLength(1))
    const again = await read(rows)
    expect(again.get('a')).toMatchObject({ workspacePath: '//192.0.2.1/x/p', workspaceBytes: null })
    expect(again.get('b')?.workspaceBytes).toBe(4096)
    expect(resolved.filter((path) => path.includes('192.0.2.1'))).toEqual([])
    expect(measured.filter((path) => path.includes('192.0.2.1'))).toEqual([])
  } finally {
    dead.clear()
    rmSync(here, { recursive: true, force: true })
  }
})
it('storage sampling coalesces shared paths, bounds concurrency and never stalls inventory', async () => {
  let now = 100_000
  const pending: Array<(size: number) => void> = []
  const size = vi.fn(() => new Promise<number>(resolve => pending.push(resolve)))
  const read = createHarnessStorageReader({ now: () => now, size, transcript: async () => 70, canonical: async path => path === '/alias' ? '/project' : path })
  const agents = [{ agentId: 'a', cwd: '/project', transcriptPath: '/log' }, { agentId: 'b', cwd: '/alias' }, { agentId: 'c', cwd: '/other' }, { agentId: 'd', cwd: '/third' }]
  const first = await read(agents)
  expect(first.get('a')).toMatchObject({ workspaceBytes: null, transcriptBytes: 70, workspacePath: '/project' })
  expect(size).toHaveBeenCalledTimes(2)
  pending[0](1000); pending[1](2000)
  await vi.waitFor(() => expect(size).toHaveBeenCalledTimes(3))
  pending[2](3000)
  await Promise.resolve()
  expect((await read(agents)).get('b')?.workspaceBytes).toBe(1000)
  expect(size).toHaveBeenCalledTimes(3)
  now += 61_000
  await read(agents)
  expect(size).toHaveBeenCalledTimes(5)
  pending[3](1100); pending[4](2100)
  await vi.waitFor(() => expect(size).toHaveBeenCalledTimes(6))
  pending[5](3100)
})
it('storage failures and unknown transcripts remain unknown and do not immediately retry', async () => {
  const size = vi.fn(async () => { throw Error('denied') })
  const read = createHarnessStorageReader({ now: () => 10000, size, transcript: async () => { throw Error('missing') }, canonical: async p => p })
  const rows = [{ agentId: 'a', cwd: '/project', transcriptPath: '/unreadable' }, { agentId: 'b', cwd: '/' }]
  await read(rows)
  const values = await read(rows)
  expect(values.get('a')).toMatchObject({ workspaceBytes: null, transcriptBytes: null })
  expect(values.get('b')?.workspaceBytes).toBeNull()
  expect(size).toHaveBeenCalledTimes(1)
})
it('reports session storage separately, caches it, and refreshes a rotated conversation', async () => {
  const session = vi.fn(async () => 4096)
  const read = createHarnessStorageReader({ now: () => 10000, size: async () => 1e9,
    transcript: async () => 2048, canonical: async p => p, session })
  const rows = [{ agentId: 'a', sessionId: 'first', cwd: '/project', transcriptPath: '/history' }]
  await read(rows)
  await vi.waitFor(async () => expect((await read(rows)).get('a')).toMatchObject({ workspaceBytes: 1e9, sessionBytes: 4096, transcriptBytes: 2048 }))
  expect(session).toHaveBeenCalledTimes(1)
  await read([{ ...rows[0], sessionId: 'second' }])
  expect(session).toHaveBeenCalledTimes(2)
})
it('invalidates disk totals after deletion without accepting a late pre-deletion probe', async () => {
  const pending: Array<(size: number) => void> = []
  const read = createHarnessStorageReader({ now: () => 10000,
    size: () => new Promise(resolve => pending.push(resolve)), transcript: async () => null, canonical: async p => p })
  const rows = [{ agentId: 'a', cwd: '/project' }]
  await read(rows)
  await read([], true)
  await read(rows)
  pending[1](20)
  await Promise.resolve()
  pending[0](1000)
  await Promise.resolve()
  expect((await read(rows)).get('a')?.workspaceBytes).toBe(20)
})
// On POSIX each names a file that is there: with no size, it was not asked for.
it.skipIf(process.platform === 'win32')('on Windows a transcript that is a device or a stream by its name has no size, and one on a share has', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-')), host = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    const file = join(dir, 's.jsonl'), stream = join(dir, 'of:stream', 's.jsonl')
    mkdirSync(join(dir, 'of:stream'))
    for (const path of [file, stream]) writeFileSync(path, '{"a":1}\n')
    const rows = [file, `/${file}`, `//.${file}`, stream, dir, join(dir, 'missing')].map((transcriptPath, n) => ({ agentId: `${n}`, transcriptPath }))
    const sizes = async (platform: NodeJS.Platform) => {
      Object.defineProperty(process, 'platform', { ...host, value: platform })
      const read = await createHarnessStorageReader()(rows)
      return rows.map(row => read.get(row.agentId)!.transcriptBytes)
    }
    expect(await sizes('linux')).toEqual([8, 8, 8, 8, null, null])
    expect(await sizes('win32')).toEqual([8, 8, null, null, null, null])
  } finally {
    Object.defineProperty(process, 'platform', host)
    rmSync(dir, { recursive: true, force: true })
  }
})
