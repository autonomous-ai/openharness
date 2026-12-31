// The devices process's part in one Chief on every computer: what it hands the engine and when (the engine's own work is
// chief/shared/share.spec.ts).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chiefFolder } from '../chief/folder.js'
import { Book, none } from '../chief/shared/book.js'
import { Share } from '../chief/shared/share.js'
import { Kept } from '../chief/listen/kept.js'
import { openOthers } from '../chief/listen/others.js'
import { openOthersFile } from '../chief/shared/othersFile.js'
import { Words } from '../chief/shared/words.js'
import { createWatchDesk } from '../chief/watch/remote.js'
import type { ListedMachine } from '../device/machineList.js'
import { createChiefSharing, type ChiefSharingDeps } from './devicesChief.js'

vi.mock('../chief/watch/remote.js', async (original) => {
  const real = await original<typeof import('../chief/watch/remote.js')>()
  return { ...real, createWatchDesk: vi.fn(real.createWatchDesk) }
})

let dataDir: string
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'devices-chief-')) })
afterEach(() => { vi.restoreAllMocks(); rmSync(dataDir, { recursive: true, force: true }) })
const soon = () => new Promise<void>((done) => setTimeout(done, 20))
const row = (machineId: string, over: Partial<ListedMachine> = {}): ListedMachine => ({ machineId, name: `Mac ${machineId}`, state: 'ready', authMode: 'self', local: false, ...over })

function setup(over: Partial<ChiefSharingDeps> = {}, rows: ListedMachine[] = [row('here', { local: true }), row('b'), row('c', { state: 'offline' }), row('theirs')], source: 'backend' | 'local' | 'signed-out' = 'backend') {
  const logged: string[] = [], asked: Array<[string, unknown]> = [], told: unknown[] = []
  const sharing = createChiefSharing({
    dataDir, self: () => 'here', forgot: vi.fn(),
    machines: { list: () => ({ machines: rows, source }), find: (id) => rows.find((one) => one.machineId === id), refresh: vi.fn(async () => null) },
    linked: (id) => id !== 'theirs',
    ask: async (id, payload) => { asked.push([id, payload]); return { error: 'BAD_REQUEST' } },
    tell: (line) => { told.push(line); return true }, without: (body) => body(), changed: vi.fn(), volume: vi.fn(), over: vi.fn(), quiet: vi.fn(), places: () => ({ claude: [], codex: [] }), log: (line) => { logged.push(line) }, ...over,
  })
  return { sharing, logged, asked, told }
}
const copy = () => { const at = chiefFolder('here', dataDir)!; mkdirSync(at, { recursive: true, mode: 0o700 }); return at }

describe('what they answered in old sessions', () => {
  const session = (words: string) => ['{"type":"assistant","timestamp":"2026-11-20T09:00:00.000Z","cwd":"/work/garden","message":{"role":"assistant","content":[{"type":"text","text":"Paint it red?"}]}}', JSON.stringify({ type: 'user', timestamp: '2026-11-20T09:01:00.000Z', cwd: '/work/garden', message: { role: 'user', content: words } }), ''].join('\n')
  const lie = () => {
    const projects = join(dataDir, 'projects')
    mkdirSync(join(projects, 'garden'), { recursive: true })
    writeFileSync(join(projects, 'garden', '0b1c2d3e-0000-4000-8000-000000000001.jsonl'), session('yes, red'))
    return () => ({ claude: [projects], codex: [] })
  }

  it('is read here, asked of the computer it lies on, and told to one that asks, with none of the engine read for it', async () => {
    const heard = vi.spyOn(Share.prototype, 'heard'), { sharing, asked } = setup({ places: lie() })
    const one = { agent: '0b1c2d3e-0000-4000-8000-000000000001', machine: 'here', project: 'garden', at: '2026-11-20T09:01:00.000Z', said: 'Paint it red?', began: '', words: 'yes, red' }
    expect(await sharing.past('here', { limit: 5 })).toEqual({ answers: [one], more: false })
    const told = await sharing.heard('b', { past: { limit: 5 } })
    expect(JSON.parse(gunzipSync(Buffer.from(told.gz as string, 'base64')).toString())).toEqual({ answers: [one], more: false })
    expect(await sharing.past('b', { limit: 5, before: '2026-11-20T09:01:00.000Z' })).toBeNull()
    expect(asked).toEqual([['b', { chief: { past: { limit: 5, before: '2026-11-20T09:01:00.000Z' } } }]])
    expect(heard).not.toHaveBeenCalled()
    sharing.stop()
  })

  it('waits while a talk is on here', async () => {
    const collect = vi.spyOn(await import('../chief/decide/collect.js'), 'openCollect'), { sharing, logged } = setup({ places: lie() })
    sharing.talks(true)
    await sharing.past('b', { limit: 5 })
    const { isTalking, log } = collect.mock.calls[0]![0]
    expect(isTalking()).toBe(true)
    sharing.talks(false)
    expect(isTalking()).toBe(false)
    log('past: a session cannot be read · EIO')
    expect(logged).toEqual(['[chief] past: a session cannot be read · EIO'])
    sharing.stop()
  })

  it('that cannot be read is said by its kind alone', async () => {
    const { sharing, logged } = setup({ places: () => { throw Object.assign(new Error('SECRET'), { code: 'EIO' }) } })
    expect(await sharing.past('here', { limit: 5 })).toBeNull()
    expect(logged).toEqual(['[chief] past: not read · EIO'])
    sharing.stop()
  })
})

describe('Listen on the devices side', () => {
  const at = (): string => new Date().toISOString()
  const news = () => ({ v: 1, t: at(), told: 0, pro: { b: at() }, have: { n: 0 } })
  it('accepts the outside notice only from a linked peer and only as an explicit mark', async () => {
    const apps = vi.fn(), listen = vi.fn(), { sharing } = setup({ apps, listen })
    try {
      const words = { ...news(), pro: { b: at(), '.apps': true } }
      expect(await sharing.heard('theirs', { words })).toEqual({ error: 'BAD_REQUEST' })
      await sharing.heard('b', { words: { ...words, pro: { b: at(), '.apps': 'true' } } })
      expect(listen).toHaveBeenCalledWith(true, true)
      expect(apps).not.toHaveBeenCalled()
      await sharing.heard('b', { words })
      await sharing.heard('b', { words })
      expect(apps.mock.calls).toEqual([[true]])
    } finally { sharing.stop() }
    await vi.waitFor(() => expect(apps.mock.calls).toEqual([[true], [false]]))
  })

  it('hands on a peer’s recent touch once and ignores a future or expired time', async () => {
    const { sharing, told } = setup({ listen: vi.fn() })
    try {
      sharing.proCame()
      await sharing.heard('b', { words: news() })
      const now = Date.now(), t = new Date(now).toISOString()
      for (const deskAt of [now + 1, now - 60_000, now - 1_000, now - 1_000]) {
        await sharing.heard('b', { words: { ...news(), t, deskAt } })
      }
      const times = told.flatMap((line) => line && typeof line === 'object' && 'deskAt' in line ? [line.deskAt] : [])
      expect(times).toHaveLength(1)
      expect(times[0]).toBeGreaterThanOrEqual(now - 1_000)
      expect(times[0]).toBeLessThanOrEqual(Date.now() - 1_000)
    } finally { sharing.stop() }
  })

  const roster = () => ({
    ...news(), words: { run: 'r1', from: 0, to: 1, newest: 1 }, states: { on: '0123456789abcdef', rev: 1 },
    pack: gzipSync(JSON.stringify({
      states: [{ id: 'docs', name: 'Docs', engine: 'Codex', folder: 'shelf', state: 'idle', at: at() }],
      accounts: [{ name: 'Work', engine: 'Codex', limits: [] }],
      words: { docs: [{ n: 1, at: at(), from: 'agent', text: 'Ready?' }] },
    })).toString('base64'),
  })
  it('keeps the last roster, accounts and words when this computer restarts with the other offline', async () => {
    const folder = copy(), rows = [row('here', { local: true }), row('b')]
    const first = setup({ listen: vi.fn() }, rows)
    try {
      first.sharing.proCame()
      await first.sharing.heard('b', { words: roster() })
      expect(new Kept(folder).read('b', 'docs')).toMatchObject([{ text: 'Ready?' }])
    } finally { first.sharing.stop() }
    rows[1] = row('b', { state: 'offline' })
    const listen = vi.fn(), { sharing, asked } = setup({ listen }, rows)
    try {
      sharing.resume()
      await vi.waitFor(() => expect(listen).toHaveBeenCalledWith(true, false))
      const others = openOthers({ folder, log: vi.fn(), tookBack: vi.fn(), moved: vi.fn() })
      expect(others.machines()).toEqual([{ id: 'b', name: 'Mac b', reachable: false }])
      expect(others.agents()).toMatchObject([{ id: 'docs', last: 1 }])
      expect(others.accounts()).toMatchObject([{ accounts: [{ name: 'Work' }] }])
      expect(asked).toEqual([])
      // An authoritative empty list replaces the saved one, even with no new words.
      rows[1] = row('b')
      await sharing.heard('b', { words: { ...news(), states: { on: '0123456789abcdef', rev: 2 } } })
      others.line({ words: 'b', agents: [] })
      expect(others.agents()).toEqual([])
      expect(others.accounts()).toMatchObject([{ accounts: [] }])
      others.close()
    } finally { sharing.stop() }
  })

  it('restores the live roster after forget without waiting for a different row or restoring forgotten words', async () => {
    const folder = copy(), { sharing } = setup({ listen: vi.fn() })
    try {
      sharing.proCame()
      await sharing.heard('b', { words: roster() })
      const file = openOthersFile({ folder, log: vi.fn() })
      expect(file.computers()[0]?.rows).toMatchObject([{ id: 'docs' }])
      expect(await sharing.forget()).toMatchObject({ ok: true })
      expect(file.computers()[0]).toMatchObject({ rows: [{ id: 'docs' }], accounts: [{ name: 'Work' }] })
      expect(new Kept(folder).read('b', 'docs')).toEqual([])
    } finally { sharing.stop() }
  })

  it('tells the new stream to look again if a peer answered before the stream opened', async () => {
    const { sharing, told } = setup({ listen: vi.fn() }, [row('here', { local: true }), row('b')])
    try {
      await sharing.heard('b', { words: news() })
      told.length = 0
      sharing.chiefCame()
      await vi.waitFor(() => expect(told).toContainEqual({ words: 'b' }))
    } finally { sharing.stop() }
  })

  it('keeps the age of a remote Pro for startup without giving it another week', async () => {
    const { sharing } = setup({ listen: vi.fn() })
    const remote = new Date(Date.now() - 5 * 86_400_000)
    try {
      await sharing.heard('b', { words: { ...news(), pro: { b: remote.toISOString() } } })
      expect(Math.abs(statSync(join(dataDir, 'chief-listen')).mtimeMs - remote.getTime())).toBeLessThan(1_000)
    } finally { sharing.stop() }
  })
  it('updates the roster even with no words and stops accepting a computer that is no longer linked', async () => {
    const rows = [row('here', { local: true }), row('b'), row('c')]
    const folder = copy(), { sharing, told } = setup({ listen: vi.fn() }, rows)
    try {
      await sharing.heard('b', { words: news() })
      const file = openOthersFile({ folder, log: vi.fn() })
      expect(file.computers()[0]).toMatchObject({ id: 'b', isHeard: true })
      rows[1] = row('b', { state: 'offline' })
      rows.pop()
      sharing.listed()
      await vi.waitFor(() => expect(file.computers()).toMatchObject([{ id: 'b', isOn: false }]))
      expect(told).toContainEqual({ words: 'c' })
      expect(await sharing.heard('c', { words: news() })).toEqual({ error: 'BAD_REQUEST' })
    } finally { sharing.stop() }
  })

  it('resumes alone after a restart without a local Pro and stops once the account has seen none for seven days', async () => {
    const listen = vi.fn(), folder = copy()
    const { sharing } = setup({ listen })
    try {
      vi.useFakeTimers({ now: new Date('2026-12-31T09:00:00.000Z') })
      writeFileSync(join(folder, 'pro.json'), JSON.stringify({ b: at() }))
      sharing.resume()
      await sharing.heard('b', { words: news() })
      expect(listen).toHaveBeenLastCalledWith(true, true)
      await vi.advanceTimersByTimeAsync(7 * 86_400_000 + 60_000)
      expect(listen).toHaveBeenLastCalledWith(false, false)
      expect(sharing.isWaiting()).toBe(false)
    } finally { sharing.stop(); vi.useRealTimers() }
  })
  it('starts alone when a peer has a Pro, then starts with the brain when one comes here', async () => {
    const listen = vi.fn()
    const { sharing, asked } = setup({ listen })
    try {
      sharing.resume()
      expect(listen).not.toHaveBeenCalled()
      expect(await sharing.heard('theirs', { words: news() })).toEqual({ error: 'BAD_REQUEST' })
      expect(await sharing.heard('b', { words: news() })).toMatchObject({ chief: { words: { v: 1 } } })
      expect(listen).toHaveBeenLastCalledWith(true, true)
      expect(sharing.isWaiting()).toBe(true)
      sharing.proCame()
      await vi.waitFor(() => expect(listen).toHaveBeenLastCalledWith(true, false))
      expect(asked.every(([id]) => id === 'b')).toBe(true)
    } finally { sharing.stop() }
  })

  it('shows only linked computers, publishes a row after its words, and notifies the stream once', async () => {
    const folder = copy(), tell = vi.fn<ChiefSharingDeps['tell']>(() => true), { sharing } = setup({ listen: vi.fn(), tell })
    try {
      sharing.proCame()
      await vi.waitFor(() => expect(sharing.isWaiting()).toBe(true))
      const row = { id: 'docs', engine: 'Codex', name: 'Docs', folder: '/home/example/shelf', state: 'asking', at: at() }
      const words = { ...news(), words: { run: 'r1', from: 0, to: 1, newest: 1 }, states: { on: '0123456789abcdef', rev: 1 },
        pack: gzipSync(JSON.stringify({ states: [row], words: { docs: [{ n: 1, at: at(), from: 'agent', text: 'Ready?' }] } })).toString('base64') }
      tell.mockClear()
      expect(await sharing.heard('b', { words })).toMatchObject({ chief: { words: { have: { n: 1 } } } })
      expect(new Kept(folder).read('b', 'docs')).toMatchObject([{ text: 'Ready?' }])
      const file = openOthersFile({ folder, log: vi.fn() })
      expect(file.name()).toBe('Mac here')
      expect(file.computers().map(({ id }) => id)).toEqual(['b', 'c'])
      expect(file.computers()[0]?.rows).toMatchObject([{ id: 'docs', folder: 'shelf', state: 'asking' }])
      await sharing.heard('b', { words })
      expect(tell.mock.calls.filter(([line]) => 'words' in line)).toEqual([[{ words: 'b', agents: ['docs'] }]])
    } finally { sharing.stop() }
  })

  it('passes only a local wake-up to Words, and forwards local state and deletion from the file', async () => {
    const wrote = vi.spyOn(Words.prototype, 'wrote'), forgot = vi.spyOn(Words.prototype, 'forgot')
    const folder = copy(), { sharing } = setup({ listen: vi.fn() })
    try {
      await sharing.heard('b', { words: news() })
      sharing.wordsWritten()
      await vi.waitFor(() => expect(wrote).toHaveBeenCalledWith('words'))
      writeFileSync(join(folder, 'states.json'), JSON.stringify({ rows: [{ id: 'docs', name: 'Docs', state: 'idle', at: at() }], purged: ['old'] }))
      await vi.waitFor(() => expect(wrote).toHaveBeenCalledWith('states'), { timeout: 2_500 })
      await vi.waitFor(() => expect(forgot).toHaveBeenCalledWith('here', 'old'))
    } finally { sharing.stop() }
  })
})

describe('its code', () => {
  it('is read for a Pro, for another computer\'s word, or for a copy that is here; never for a list or a line', async () => {
    const resume = vi.spyOn(Share.prototype, 'resume'), came = vi.spyOn(Share.prototype, 'proCame')
    const { sharing } = setup()
    sharing.resume(); sharing.listed(); sharing.back('b'); sharing.gone('b'); sharing.alive('b'); sharing.chiefWent(); sharing.stop()
    await soon()
    expect([resume.mock.calls.length, sharing.isWaiting()]).toEqual([0, false])
    writeFileSync(join(copy(), 'book.json'), '{"me":"aaaaaaaa"}')
    sharing.resume()
    sharing.proCame()
    await vi.waitFor(() => expect(came).toHaveBeenCalledOnce())
    // In the order they came.
    expect(resume.mock.invocationCallOrder[0]).toBeLessThan(came.mock.invocationCallOrder[0]!)
    sharing.stop()
  })

  it('is not read with nobody signed in, and a word from elsewhere is answered so', async () => {
    const { sharing } = setup({ self: () => '' }, [], 'signed-out')
    sharing.resume()
    expect(await sharing.heard('b', { me: 'aaaaaaaa', have: {}, base: {} })).toEqual({ error: 'NOT_READY' })
    expect(await sharing.forget()).toEqual({ ok: false })
    sharing.stop()
  })
})

it('answers a computer that watches this one\'s Chief, and reads none of the engine for it', async () => {
  const heard = vi.spyOn(Share.prototype, 'heard')
  const { sharing } = setup()
  copy()
  expect(await sharing.heard('b', { watch: { find: true } })).toEqual({ ok: true, runs: false, wrote: 0 })
  expect(await sharing.heard('b', { watch: { ask: { get: 'events' } } })).toEqual({ ok: true, gz: expect.any(String) })
  expect(heard).not.toHaveBeenCalled()
  sharing.stop()
})

it('says in its log what went wrong for one who watches, and ends whatever that comes to', async () => {
  const close = vi.fn(async () => { throw new Error('SECRET') })
  vi.mocked(createWatchDesk).mockImplementationOnce((_folder, log) => ({
    heard: async () => {
      log('not read · EIO')
      return { ok: false }
    },
    close,
  }) as never)
  const { sharing, logged } = setup()
  expect(await sharing.heard('b', { watch: { find: true } })).toEqual({ ok: false })
  sharing.stop()
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  await soon()
  expect(logged).toEqual(['[chief] watch: not read · EIO'])
})

describe('what happens here', () => {
  it('goes on to the engine: Chief that came and went, what it wrote, what it asks for, and the other computers', async () => {
    const did: string[] = []
    for (const name of ['proCame', 'chiefCame', 'chiefWent', 'wrote', 'back', 'gone', 'listed', 'stop'] as const) vi.spyOn(Share.prototype, name).mockImplementation((...args: unknown[]) => { did.push([name, ...args].join(' ').trim()) })
    vi.spyOn(Share.prototype, 'take').mockImplementation(async (id) => id === 'd1-aaa')
    const { sharing } = setup()
    sharing.proCame(); sharing.chiefCame(); sharing.wrote('2026-12-29T03:00:00.000Z'); sharing.listed()
    // It answers on the lane with every session: it is back only when it had gone.
    sharing.alive('b'); sharing.gone('b'); sharing.alive('b'); sharing.alive('b'); sharing.back('c'); sharing.chiefWent(); sharing.stop()
    expect([await sharing.take('d1-aaa'), await sharing.take('d2-aaa')]).toEqual([true, false])
    expect(did).toEqual(['proCame', 'chiefCame', 'wrote 2026-12-29T03:00:00.000Z', 'listed', 'gone b', 'back b', 'back c', 'chiefWent', 'stop'])
  })

  it('goes on to the engine: what they do here, and a talk that is on; and with none this is the only computer', async () => {
    const did: string[] = []
    for (const name of ['proCame', 'proWent', 'acted', 'talks'] as const) vi.spyOn(Share.prototype, name).mockImplementation((...args: unknown[]) => { did.push([name, ...args].join(' ')) })
    const begins = vi.spyOn(Share.prototype, 'mayBegin', 'get').mockReturnValue(false)
    const { sharing } = setup()
    // Nobody has a Pro here: its code is not read for an unlock.
    sharing.acted(); sharing.talks(true); sharing.proWent()
    expect(sharing.mayBegin()).toBe(true)
    sharing.proCame(); sharing.acted(); sharing.talks(true); sharing.talks(false); sharing.proWent()
    await vi.waitFor(() => expect(did).toEqual(['proCame', 'acted', 'talks true', 'talks false', 'proWent']))
    expect(sharing.mayBegin()).toBe(false)
    expect(begins).toHaveBeenCalledOnce()
    sharing.stop()
  })

  it('ends a talk here that was taken over at another computer, and tells its Chief that one is on there', async () => {
    const over = vi.fn(), at = copy(), { sharing, told } = setup({ over, ask: async () => ({ ok: true }) })
    sharing.proCame(); sharing.chiefCame(); sharing.acted(); sharing.talks(true)
    const there = new Book(join(dataDir, 'there'))
    const here = { n: 5, w: new Date(Date.now() + 1_000).toISOString(), pro: true, talk: true }
    expect(await sharing.heard('b', { me: there.me, have: none(), base: none(), since: new Date().toISOString(), at: { ...here, talk: false, n: 0 } })).toMatchObject({ chief: { at: { n: 1, pro: true, talk: true } } })
    expect(over).not.toHaveBeenCalled()
    expect(await sharing.heard('b', { move: { ...here, w: new Date(Date.now() + 2_000).toISOString() }, seen: true })).toEqual({ ok: true })
    expect(over).toHaveBeenCalledOnce()
    expect(told).toEqual(expect.arrayContaining([{ seen: true }, { talks: true }]))
    expect(await sharing.heard('b', { move: { n: -1 } })).toEqual({ error: 'BAD_REQUEST' })
    expect(JSON.parse(readFileSync(join(at, 'share.json'), 'utf8'))).toEqual({ n: 1 })
    sharing.stop()
  })

  it('asks the account\'s own computers that are pinned here and on', async () => {
    const { sharing, asked, logged } = setup()
    sharing.proCame()
    await vi.waitFor(() => expect(asked.map(([id]) => id)).toEqual(['b']))
    expect(asked[0]![1]).toMatchObject({ chief: { me: expect.any(String) } })
    await vi.waitFor(() => expect(logged).toEqual(['[chief] share: a computer has no Chief to share with']))
    sharing.stop()
  })

  it('a fault of the engine\'s stops no answer of the person\'s', async () => {
    vi.spyOn(Share.prototype, 'take').mockRejectedValue(Object.assign(new Error('SECRET'), { code: 'EIO' }))
    const { sharing, logged } = setup()
    expect(await sharing.take('d1-aaa')).toBe(true)
    expect(logged.join()).toMatch(/EIO/)
    expect(logged.join()).not.toContain('SECRET')
  })

  it('a fault of the engine\'s is said by its kind, and no more', async () => {
    vi.spyOn(Share.prototype, 'proCame').mockImplementation(() => { throw Object.assign(new Error('SECRET'), { code: 'EIO' }) })
    const { sharing, logged } = setup()
    sharing.proCame()
    await vi.waitFor(() => expect(logged).toHaveLength(1))
    expect(logged[0]).toMatch(/EIO/)
    expect(logged[0]).not.toContain('SECRET')
  })
})

describe('how loud a Pro speaks', () => {
  it('is known to the other computers once they asked for it here, and here once they asked for it there', async () => {
    const volume = vi.fn(), at = copy(), { sharing } = setup({ volume })
    sharing.setVolume('a'.repeat(16), 4)
    await vi.waitFor(() => expect(readFileSync(join(at, 'settings.jsonl'), 'utf8')).toMatch(/"pro":"a{16}","volume":4/))
    expect(volume).toHaveBeenLastCalledWith('a'.repeat(16), 4)
    const there = new Book(join(dataDir, 'there'), () => Date.now() + 5)
    there.write('settings', { pro: 'a'.repeat(16), volume: 7 })
    there.readOn()
    const pack = gzipSync(JSON.stringify({ lines: there.after(none(), 1e6).lines })).toString('base64')
    expect(await sharing.heard('b', { me: there.me, have: there.have(), base: none(), pack })).toMatchObject({ chief: {} })
    expect(volume).toHaveBeenLastCalledWith('a'.repeat(16), 7)
    sharing.stop()
  })

  it('that cannot be written is said by its kind alone', async () => {
    vi.spyOn(Share.prototype, 'setVolume').mockRejectedValue(Object.assign(new Error('SECRET'), { code: 'ENOSPC' }))
    const { sharing, logged } = setup()
    sharing.setVolume('a'.repeat(16), 4)
    await vi.waitFor(() => expect(logged.join()).toMatch(/ENOSPC/))
    expect(logged.join()).not.toContain('SECRET')
  })
})

describe('forget', () => {
  it('is over once it is deleted here, Chief being down meanwhile, and names who is told later', async () => {
    const at = copy()
    writeFileSync(join(at, 'decisions.jsonl'), 'SECRET')
    const down: string[] = [], changed = vi.fn()
    const { sharing, asked, logged } = setup({
      changed,
      without: async (body) => { down.push('down'); const did = await body(); down.push(existsSync(join(at, 'decisions.jsonl')) ? 'still there' : 'deleted'); return did },
    })
    // [c] is off, and [b] has a Harness from before Chief: nothing was ever kept there.
    expect(await sharing.forget()).toEqual({ ok: true, later: ['Mac c'] })
    expect(down).toEqual(['down', 'deleted'])
    expect(readdirSync(at)).toEqual(['book.json'])
    expect(asked.map(([id]) => id)).toEqual(['b'])
    expect(logged[0]).toBe('[chief] share: the person said forget, and it is forgotten here')
    // It has to hear when that one is back.
    expect(sharing.isWaiting()).toBe(true)
    expect(changed).toHaveBeenCalled()
    sharing.stop()
  })

  it('names one that left the account meanwhile as another computer, and none while the list is not known', async () => {
    const rows = [row('b', { state: 'offline' })], list = () => ({ machines: rows, source: 'backend' as const })
    const gone = setup({ machines: { list, find: () => undefined, refresh: async () => null } })
    // Not in the list any more, it cannot be known to be off: it is asked, and does not answer.
    expect(await gone.sharing.forget()).toEqual({ ok: true, later: [] })
    gone.sharing.stop()
    const silent = setup({ machines: { list, find: () => undefined, refresh: async () => null }, ask: async () => { throw new Error('notice_post timed out') } })
    expect(await silent.sharing.forget()).toEqual({ ok: true, later: ['Another computer'] })
    silent.sharing.stop()
    const out = setup({}, [row('b')], 'signed-out')
    expect(await out.sharing.forget()).toEqual({ ok: true, later: [] })
    expect(out.asked).toEqual([])
    out.sharing.stop()
  })

  it('does not wait for a list that does not come', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { sharing } = setup({ machines: { list: () => ({ machines: [], source: 'local' }), find: () => undefined, refresh: () => new Promise(() => {}) } })
      const forgetting = sharing.forget()
      let is: unknown
      void forgetting.then((answer) => { is = answer })
      for (let i = 0; i < 100 && !is; i++) { await vi.advanceTimersByTimeAsync(100); await new Promise((next) => setImmediate(next)) }
      expect(is).toEqual({ ok: true, later: [] })
      sharing.stop()
    } finally { vi.useRealTimers() }
  })

  it('that failed says so, and why in the log alone', async () => {
    const { sharing, logged } = setup({ without: async () => { throw Object.assign(new Error('SECRET'), { code: 'EBUSY' }) } })
    expect(await sharing.forget()).toEqual({ ok: false })
    expect(logged.at(-1)).toMatch(/^\[chief\] forget: not done · .*EBUSY/)
    expect(logged.join()).not.toContain('SECRET')
    sharing.stop()
  })
})
