import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chiefFolder } from './folder.js'
import { LOOK_MS, runChief, type ChiefParts } from './main.js'
import { holding } from './shared/book.js'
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
      return { agents: () => [], agent: () => undefined, runs: async () => null, read: async () => [], search: async () => [], follow: () => () => {}, spoke: () => {}, machines: () => [], accounts: () => [], presence: () => ({ there: false, since: '', lastWord: '' }), followPresence: () => () => {}, line: (line) => { happened.push(`read ${JSON.stringify(line)}`) }, close: async () => { happened.push('reader closed') } }
    },
    openBrain: async () => {
      happened.push('brain')
      return { line: (line) => { happened.push(`heard ${JSON.stringify(line)}`) }, close: async () => { happened.push('brain closed') } }
    },
    openChief: (line) => { happened.push('stream'); hear = line; return { close: () => { happened.push('stream closed') } } },
    devices: { news: async () => {}, keys: async () => {}, list: async () => {}, say: async () => true, makes: async () => {}, through: async () => {}, ready: async () => {}, room: async () => {}, aside: async () => {}, end: async () => {}, over: async () => {}, volume: async () => 10, send: async () => ({ ok: true }), drop: async () => false, take: async () => true, wrote: () => {}, model: () => {} },
    past: async () => null,
    wroteWords: () => { happened.push('words') },
    readsApps: () => { happened.push('apps') },
    takesKey: async () => 'took',
    isRefused: () => false,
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
    expect(happened).toEqual(['reader', 'brain', 'stream', 'read {"heard":{"id":"v1","text":"hello"}}', 'heard {"heard":{"id":"v1","text":"hello"}}', 'stream closed', 'brain closed', 'reader closed'])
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

  it('only listens where no Pro is: no model is asked, and nothing thinks or speaks', async () => {
    let folder = join(root, 'chief', 'a'), given: Parameters<ChiefParts['openReader']>[0] | undefined
    const opened = parts(), none = async (): Promise<never> => { throw new Error('is not asked') }
    const run = runChief({ ...opened, folder: () => folder, isAlone: true, modelAccess: none, takesKey: none, openReader: async (options) => { given = options; return opened.openReader(options) } }, over.signal, () => {})
    await vi.advanceTimersByTimeAsync(LOOK_MS * 3)
    expect(happened).toEqual(['reader'])
    expect([given!.isAlone, given!.past]).toEqual([true, undefined])
    given!.wrote()
    given!.readsApps!()
    expect(happened).toEqual(['reader', 'words', 'apps'])
    // Another account's agents are another Chief's.
    folder = join(root, 'chief', 'b')
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await run
    expect(happened).toEqual(['reader', 'words', 'apps', 'reader closed'])
  })

  it('tells what reads when all was last forgotten, also once that is while it runs', async () => {
    const at = join(root, 'chief', 'a')
    mkdirSync(at, { recursive: true, mode: 0o700 })
    writeFileSync(join(at, 'book.json'), JSON.stringify({ me: 'aaaaaaaa', forgot: { w: '2026-12-29T03:00:00.000Z', have: { decisions: {}, talk: {}, rules: {} } } }))
    let forgotten: (() => string | undefined) | undefined
    const opened = parts(), run = runChief({ ...opened, openReader: async (options) => { forgotten = options.forgotten; return opened.openReader(options) } }, over.signal, () => {})
    await settle()
    expect(forgotten!()).toBe('2026-12-29T03:00:00.000Z')
    over.abort()
    await run
  })

  /** When it asks whether its model answers, in seconds from its start, and what it says of it. */
  async function asks(answers: Array<'took' | 'refused' | 'none' | { until: number }>, forMs: number) {
    const said: boolean[] = [], at: number[] = [], began = Date.now()
    const run = runChief(parts({
      devices: { ...parts().devices, model: (out) => { said.push(out) } },
      takesKey: async () => { at.push((Date.now() - began) / 1_000); return answers[at.length - 1] ?? 'none' },
    }), over.signal, () => {})
    await vi.advanceTimersByTimeAsync(forMs)
    over.abort()
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await run
    return { said, at }
  }

  it('says once that its model answers, and asks no more', async () => {
    expect(await asks(['took', 'refused'], 3_600_000)).toEqual({ said: [false], at: [0] })
  })

  it('asks one that is away ever more rarely, to once in ten minutes, and says nothing of it', async () => {
    expect(await asks([], 2_400_000)).toEqual({ said: [], at: [0, 5, 15, 35, 65, 125, 245, 545, 1_145, 1_745, 2_345] })
  })

  it('asks one that refused once in ten minutes, and says that and its answer', async () => {
    expect(await asks(['none', 'refused', 'none', 'refused', 'took'], 7_200_000)).toEqual({ said: [true, true, false], at: [0, 5, 605, 1_205, 1_805] })
  })

  it('does not ask one whose day is used up before that is over', async () => {
    expect(await asks([{ until: Date.now() + 7_200_000 }, 'took'], 9_000_000)).toEqual({ said: [true, false], at: [0, 7_200] })
  })

  it('says of no model at all whether that was a no, or only a server that is away', async () => {
    const said: boolean[] = []
    let isRefused = false
    const run = runChief(parts({ devices: { ...parts().devices, model: (out) => { said.push(out) } }, modelAccess: async () => null, isRefused: () => isRefused }), over.signal, () => {})
    await settle()
    expect(said).toEqual([])
    isRefused = true
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(said).toEqual([true])
    over.abort()
    await vi.advanceTimersByTimeAsync(LOOK_MS)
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

  it('has its folder to itself until all is closed, so it can be deleted once it has ended and not before', async () => {
    const at = join(root, 'chief', 'a'), run = runChief(parts(), over.signal, () => {})
    await settle()
    expect(happened).toContain('stream')
    await expect(holding(at, () => {}, 0)).rejects.toThrow()
    over.abort()
    await run
    await holding(at, () => { happened.push('deleted') }, 0)
    expect(happened.slice(-2)).toEqual(['reader closed', 'deleted'])
  })

  it('finishes a forgetting that broke off before anything is read', async () => {
    const at = join(root, 'chief', 'a')
    mkdirSync(join(at, 'events'), { recursive: true, mode: 0o700 })
    writeFileSync(join(at, 'decisions.jsonl'), '{"id":"d1"}\n')
    writeFileSync(join(at, 'book.json'), JSON.stringify({ me: 'aaaaaaaa', forgot: { w: '2026-12-29T03:00:00.000Z', have: { decisions: {}, talk: {}, rules: {} } }, isHalf: true }))
    let there: string[] = []
    const opened = parts()
    const run = runChief({ ...opened, openReader: async (options) => { there = readdirSync(at); return opened.openReader(options) } }, over.signal, () => {})
    await settle()
    expect(there.filter((name) => !name.endsWith('.lock')).sort()).toEqual(['book.json', 'running.json'])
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
