import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chiefFolder, liveOrder, LOOK_MS, runChief, type ChiefParts } from './main.js'
import type { ChiefAgent, ChiefChange, ChiefLine, ModelAccess } from './types.js'

const model: ModelAccess = { baseUrl: 'http://127.0.0.1:1', keyHelper: 'k', model: 'm', key: async () => 'k' }

describe('Chief, joined', () => {
  let root: string
  let happened: string[]
  let hear: (line: ChiefLine) => void
  let over: AbortController

  const parts = (given: Partial<ChiefParts> = {}): ChiefParts => ({
    folder: () => join(root, 'chief', 'a'),
    modelAccess: async () => model,
    openReader: async () => {
      happened.push('reader')
      return { agents: () => [], agent: () => undefined, read: async () => [], search: async () => [], follow: () => () => {}, machines: () => [], close: async () => { happened.push('reader closed') } }
    },
    openBrain: async () => {
      happened.push('brain')
      return { line: (line) => { happened.push(`heard ${JSON.stringify(line)}`) }, close: async () => { happened.push('brain closed') } }
    },
    openChief: (line) => { happened.push('stream'); hear = line; return { close: () => { happened.push('stream closed') } } },
    devices: { light: async () => {}, say: async () => true, end: async () => {}, send: async () => ({ ok: true }) },
    keys: async () => {},
    ...given,
  })
  const settle = () => vi.advanceTimersByTimeAsync(0)

  beforeEach(() => { vi.useFakeTimers(); root = mkdtempSync(join(tmpdir(), 'chief-main-')); happened = []; over = new AbortController() })
  afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }) })

  it('opens what reads, then the brain, then the stream, and closes them the other way round', async () => {
    const run = runChief(parts(), over.signal, () => {})
    await settle()
    hear({ heard: { id: 'v1', text: 'hello' } })
    over.abort()
    await run
    expect(happened).toEqual(['reader', 'brain', 'stream', 'heard {"heard":{"id":"v1","text":"hello"}}', 'stream closed', 'brain closed', 'reader closed'])
  })

  it('keeps its folder to the person alone', async () => {
    const run = runChief(parts(), over.signal, () => {})
    await settle()
    expect(statSync(join(root, 'chief', 'a')).mode & 0o777).toBe(process.platform === 'win32' ? 0o666 : 0o700)
    over.abort()
    await run
  })

  it('reads nothing until someone is signed in and the model can be reached', async () => {
    let folder: string | null = null
    let access: ModelAccess | null = null
    const run = runChief(parts({ folder: () => folder, modelAccess: async () => access }), over.signal, () => {})
    await vi.advanceTimersByTimeAsync(LOOK_MS * 3)
    folder = join(root, 'chief', 'a')
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(happened).toEqual([])
    access = model
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(happened).toEqual(['reader', 'brain', 'stream'])
    over.abort()
    await run
  })

  it('ends when another account signs in, for a start in that account\'s folder', async () => {
    let folder = join(root, 'chief', 'a')
    const run = runChief(parts({ folder: () => folder }), over.signal, () => {})
    await settle()
    folder = join(root, 'chief', 'b')
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await run
    expect(happened.slice(-3)).toEqual(['stream closed', 'brain closed', 'reader closed'])
  })

  it('ends when its folder is deleted, to start over with nothing', async () => {
    const run = runChief(parts(), over.signal, () => {})
    await settle()
    rmSync(join(root, 'chief', 'a'), { recursive: true })
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await run
    expect(happened.at(-1)).toBe('reader closed')
  })

  it('tells the Pro its order once, and again only when the person writes to another agent', async () => {
    const agent = (id: string, personAt: string, state: ChiefAgent['state'] = 'idle') => ({ id, personAt, state }) as ChiefAgent
    expect(liveOrder([agent('never', ''), agent('gone', '2026-12-29T09:00:00Z', 'gone')])).toEqual([])
    let agents = [agent('a', '2026-12-29T01:00:00Z'), agent('b', '2026-12-29T02:00:00Z')]
    let changed: (change: ChiefChange) => void = () => {}
    const told: string[][] = []
    const opened = parts()
    const run = runChief({ ...opened, keys: async (ids) => { told.push(ids) },
      openReader: async (options) => ({ ...await opened.openReader(options), agents: () => agents, follow: (tell) => { changed = tell; return () => { changed = () => {} } } }),
    }, over.signal, () => {})
    await settle()
    changed({} as ChiefChange)
    agents = [agent('a', '2026-12-29T03:00:00Z'), agents[1]!]
    changed({} as ChiefChange)
    expect(told).toEqual([['b', 'a'], ['a', 'b']])
    over.abort()
    await run
  })

  it('closes what it had opened when the brain cannot start', async () => {
    await expect(runChief(parts({ openBrain: async () => { throw new Error('no model session') } }), over.signal, () => {})).rejects.toThrow('no model session')
    expect(happened).toEqual(['reader', 'reader closed'])
  })

  it('names an account\'s folder without its id', () => {
    expect(chiefFolder(undefined, root)).toBeNull()
    const folder = chiefFolder('machine-of-an-account', root)!
    expect(folder).toMatch(/chief[\\/][0-9a-f]{16}$/)
    expect(chiefFolder('another', root)).not.toBe(folder)
  })
})
