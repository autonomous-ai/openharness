import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutableFileIdentity } from './engineBin.js'
import type { NativeProcessImage } from './nativeProcessImages.js'
import type { ProcessRow } from './processTable.js'

/**
 * Discovery read each pane process's image and entry point again every pass, though a process's own files do not
 * change while it runs: at 128 harnesses `enrichProcessRows`' realpath and stat were 139 ms of a 60 s idle minute, and
 * scoring the same processes against every engine 150 ms more (#5674, profiled 2026-12-18). What one pass learns of
 * a process is kept by its pid, start, executable and arguments, never its pid alone, until it leaves the panes or an
 * engine on PATH changes.
 */

const os = vi.hoisted(() => ({ platform: 'darwin' as NodeJS.Platform }))
const nativeImages = vi.hoisted(() => vi.fn())
const executableFileIdentity = vi.hoisted(() => vi.fn<(path: string) => ExecutableFileIdentity | null>())
const readlink = vi.hoisted(() => vi.fn(async (path: string) => `/image${path}`))
// lsof, the helper's fallback, answers nothing.
const execFile = vi.hoisted(() => vi.fn((_command, _args, _options, callback: (error: null, stdout: string) => void) => callback(null, '')))
vi.mock('child_process', async original => ({ ...await original<typeof import('child_process')>(), execFile }))
vi.mock('./nativeProcessImages.js', () => ({ nativeProcessImages: nativeImages }))
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), platform: () => os.platform }))
vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>(), readlink }))
vi.mock('./engineBin.js', async original => ({ ...await original<typeof import('./engineBin.js')>(), executableFileIdentity }))

const { createProcessFacts, enrichProcessRows } = await import('./processTable.js')

const START = 'Fri Dec 18 10:00:00 2026'
const row = (pid: number, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, parentPid: 1, executable: 'node', startMarker: START, args: `node /opt/engine-${pid}/cli.js`, ...over })
const onDisk = (path: string): ExecutableFileIdentity => ({ path, realPath: path, fileKey: `key:${path}` })
/** The helper names every pid it is asked for, born when `ps` says. */
const helperSees = () => nativeImages.mockImplementation(async (pids: number[]) => ({
  images: new Map<number, NativeProcessImage>(pids.map(pid => [pid, { path: `/image/${pid}`, startMarker: START }])),
  unavailable: new Set<number>(),
}))
const pass = (facts: ReturnType<typeof createProcessFacts>, rows: ProcessRow[]) =>
  enrichProcessRows(rows, new Set(rows.map(each => each.pid)), facts)

beforeEach(() => {
  os.platform = 'darwin'
  nativeImages.mockReset()
  helperSees()
  executableFileIdentity.mockReset().mockImplementation(onDisk)
  readlink.mockClear()
})

describe('process facts', () => {
  it.each(['darwin', 'linux', 'win32'] as const)('a second pass over the same pid and start time calls stat 0 times (%s)', async (platform) => {
    os.platform = platform
    const facts = createProcessFacts()
    facts.generation('engines')
    const first = await pass(facts, [row(10), row(20)])
    expect(executableFileIdentity).toHaveBeenCalled()
    executableFileIdentity.mockClear()
    nativeImages.mockClear()
    readlink.mockClear()

    const second = await pass(facts, [row(10), row(20)])

    expect(executableFileIdentity).not.toHaveBeenCalled()
    expect(nativeImages).not.toHaveBeenCalled()
    expect(readlink).not.toHaveBeenCalled()
    expect(second, 'the same evidence as the pass that read it').toEqual(first)
    expect(second[0]).toMatchObject({ entrypointFileKey: 'key:/opt/engine-10/cli.js' })
  })

  it('asks the process-image helper only for rows it has no facts for', async () => {
    const facts = createProcessFacts()
    facts.generation('engines')
    await pass(facts, [row(10)])
    nativeImages.mockClear()

    const rows = await pass(facts, [row(10), row(20)])

    expect(nativeImages).toHaveBeenCalledOnce()
    expect(nativeImages.mock.calls[0][0]).toEqual([20])
    expect(rows.map(each => each.imagePath)).toEqual(['/image/10', '/image/20'])
  })

  it('asks again for a process whose image could not be read', async () => {
    const facts = createProcessFacts()
    facts.generation('engines')
    nativeImages.mockResolvedValueOnce({ images: new Map(), unavailable: new Set() })
    await pass(facts, [row(10)])
    nativeImages.mockClear()

    expect((await pass(facts, [row(10)]))[0].imagePath).toBe('/image/10')
    expect(nativeImages).toHaveBeenCalledOnce()
  })

  // An engine replaced on disk is gone for a moment. Kept as a fact, that moment left a Cursor or a Grok running as
  // `agent` with no file to be told by for as long as it ran.
  it.each([
    ['entry point', 'darwin', '/opt/engine-10/cli.js', 'entrypointFileKey'],
    ['entry point', 'linux', '/opt/engine-10/cli.js', 'entrypointFileKey'],
    ['entry point', 'win32', '/opt/engine-10/cli.js', 'entrypointFileKey'],
    ['image', 'darwin', '/image/10', 'imageFileKey'],
    ['image', 'linux', '/proc/10/exe', 'imageFileKey'],
  ] as const)('looks again for a file that was missing: the %s (%s)', async (_what, platform, missing, key) => {
    os.platform = platform
    const facts = createProcessFacts()
    facts.generation('engines')
    executableFileIdentity.mockImplementation(path => path === missing ? null : onDisk(path))
    const [without] = await pass(facts, [row(10)])
    expect(without[key]).toBeUndefined()
    executableFileIdentity.mockImplementation(onDisk)

    const [back] = await pass(facts, [row(10)])
    expect(back[key]).toBe(`key:${missing}`)

    executableFileIdentity.mockClear()
    expect((await pass(facts, [row(10)]))[0], 'and keeps it then').toEqual(back)
    expect(executableFileIdentity).not.toHaveBeenCalled()
  })

  it('asks one stat a pass for an entry point that never exists, and nothing else again', async () => {
    const facts = createProcessFacts()
    facts.generation('engines')
    executableFileIdentity.mockImplementation(path => path.endsWith('.js') ? null : onDisk(path))
    await pass(facts, [row(10)])
    executableFileIdentity.mockClear()
    nativeImages.mockClear()

    await pass(facts, [row(10)])
    await pass(facts, [row(10)])

    expect(executableFileIdentity.mock.calls).toEqual([['/opt/engine-10/cli.js'], ['/opt/engine-10/cli.js']])
    // The image it has is kept: the helper is not asked for it again.
    expect(nativeImages).not.toHaveBeenCalled()
  })

  it.each([
    ['start', { startMarker: 'Fri Dec 18 10:00:01 2026' }],
    ['start ticks', { startTicks: 42 }],
    ['args', { args: 'node /opt/engine-10/other.js' }],
    ['executable', { executable: 'bun' }],
    ['command path', { commandPath: '/opt/bin/node' }],
  ] as const)('reads a process again when its %s differs (never by pid alone)', async (_what, change) => {
    const facts = createProcessFacts()
    facts.generation('engines')
    await pass(facts, [row(10)])
    executableFileIdentity.mockClear()
    nativeImages.mockClear()
    const changed = row(10, change)
    nativeImages.mockImplementation(async (pids: number[]) => ({
      images: new Map(pids.map(pid => [pid, { path: '/image/10', startMarker: changed.startMarker }])),
      unavailable: new Set(),
    }))

    await pass(facts, [changed])

    expect(nativeImages).toHaveBeenCalledOnce()
    expect(executableFileIdentity).toHaveBeenCalled()
  })

  it('drops every fact when the engine commands\' fingerprint changes', async () => {
    const facts = createProcessFacts()
    const matched = vi.fn(() => ({ scores: [3], ambiguous: false }))
    facts.generation('engines')
    const [process] = await pass(facts, [row(10)])
    facts.matches(process, matched)
    const home = vi.fn(async () => '/home/work')
    await facts.home('codex', process, 'codexHome', home)

    facts.generation('engines')
    await pass(facts, [row(10)])
    facts.matches(process, matched)
    await facts.home('codex', process, 'codexHome', home)
    expect(nativeImages, 'the same fingerprint keeps them').toHaveBeenCalledOnce()
    expect(matched).toHaveBeenCalledOnce()
    expect(home).toHaveBeenCalledOnce()

    facts.generation('engines updated')
    await pass(facts, [row(10)])
    facts.matches(process, matched)
    await facts.home('codex', process, 'codexHome', home)
    expect(nativeImages).toHaveBeenCalledTimes(2)
    expect(matched).toHaveBeenCalledTimes(2)
    expect(home).toHaveBeenCalledTimes(2)
  })

  it('keeps no fact of a process gone from the table', async () => {
    const facts = createProcessFacts()
    const home = vi.fn(async () => '/home/work')
    const matched = vi.fn(() => ({ scores: [3], ambiguous: false }))
    const [ten] = await pass(facts, [row(10), row(20)])
    facts.matches(ten, matched)
    await facts.home('codex', ten, 'codexHome', home)

    facts.prune(new Set([20]))
    nativeImages.mockClear()
    await pass(facts, [row(10), row(20)])
    facts.matches(ten, matched)
    await facts.home('codex', ten, 'codexHome', home)

    expect(nativeImages.mock.calls[0][0]).toEqual([10])
    expect(matched).toHaveBeenCalledTimes(2)
    expect(home).toHaveBeenCalledTimes(2)
  })

  it('scores a process again when its file evidence differs', () => {
    const facts = createProcessFacts()
    const matched = vi.fn(() => ({ scores: [0], ambiguous: false }))
    facts.matches(row(10), matched)
    facts.matches(row(10), matched)
    expect(matched).toHaveBeenCalledOnce()

    // A pass whose image read failed scored the process without its file key; one that read it scores it again.
    expect(facts.matches(row(10, { imageFileKey: 'key:/image/10' }), () => ({ scores: [4], ambiguous: false })).scores).toEqual([4])
    facts.matches(row(10, { startMarker: 'Fri Dec 18 10:00:02 2026' }), matched)
    expect(matched).toHaveBeenCalledTimes(2)
  })

  it('keeps a home once it is known, and asks again while it is not', async () => {
    const facts = createProcessFacts()
    const probe = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(null)
    expect(await facts.home('codex', row(10), 'codexHome', probe)).toBeUndefined()
    expect(await facts.home('codex', row(10), 'codexHome', probe)).toBeNull()
    expect(await facts.home('codex', row(10), 'codexHome', probe)).toBeNull()
    expect(probe).toHaveBeenCalledTimes(2)

    // Another process at the same pid is asked anew.
    await facts.home('codex', row(10, { startMarker: 'Fri Dec 18 10:00:03 2026' }), 'codexHome', probe)
    expect(probe).toHaveBeenCalledTimes(3)
  })
})
