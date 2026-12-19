import { randomFillSync } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { codexSubagentResolverFor } from '../engines/codex/subagent.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { codexFiles } from './codexFiles.js'
import { copySession } from './copy.js'

/** Each folder read, how many more names than it has the year's has, each compressed file opened, and the file whose copy has no
 *  room. `held`: files that are in memory alone, by their paths: a thousand take half a minute to write and remove on a busy Mac.
 *  `fd`: of a real one, as what opens a file asks the system whether it is one. */
const disk = vi.hoisted(() => ({ read: [] as string[], more: 0, opened: [] as { fd: number }[], full: '', held: new Map<string, Buffer>(), fd: -1 }))
vi.mock('node:fs/promises', async (real) => {
  const { basename, dirname } = await import('node:path')
  const fs = (await import('../testing/silentDisk.js')).withSilentDisk(await real())
  const readdir = async (path: string, options: object) => {
    disk.read.push(path)
    const inside = await (fs.readdir as unknown as (path: string, options: object) => Promise<object[]>)(path, options)
    if (path.endsWith('2026')) return [...inside, ...Array.from({ length: disk.more }, () => ({ name: 'x', isDirectory: () => false, isFile: () => false }))]
    for (const held of disk.held.keys()) if (dirname(held) === path) inside.push({ name: basename(held), isDirectory: () => false, isFile: () => true })
    // Some disks give names in any order.
    return [...inside.filter((_, i) => i % 2), ...inside.filter((_, i) => !(i % 2))]
  }
  const open = async (...args: Parameters<typeof fs.open>) => {
    if (disk.full && String(args[0]).endsWith(`${disk.full}.harness-part`)) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    const held = disk.held.get(String(args[0]))
    if (held !== undefined) {
      return {
        fd: disk.fd, stat: async () => ({ size: held.length }), close: async () => {},
        read: async (into: Buffer, offset: number, length: number, at: number) => ({ bytesRead: held.copy(into, offset, at, at + length) }),
      } as unknown as Awaited<ReturnType<typeof fs.open>>
    }
    const file = await fs.open(...args)
    if (String(args[0]).endsWith('.zst')) disk.opened.push(file)
    return file
  }
  return { ...fs, readdir, open }
})

/** The [n]th conversation's id, in the order of their ages, as Codex makes them. */
const idOf = (n: number): string => `01a2${n.toString(16).padStart(4, '0')}-1111-7222-8333-444455556666`
const ID = idOf(0x1000), OTHER = idOf(0x1001), PARENT = idOf(0x100), FIRST = idOf(0x10)
const DAY = 'sessions/2026/12/19'
/** Where Codex keeps a conversation's rollout, and one of it since an earlier prompt was edited, with an id of its own. */
const at = (id: string, day = DAY, own = ''): string => `${day}/rollout-2026-12-19T10-00-00-${id}${own && `_${own}`}.jsonl`

let root = '', home = '', into = ''
let logged: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-codex-files-')))
  home = join(root, 'Công ty của tôi', '.codex')
  into = join(root, 'tài khoản hai')
  for (const folder of [home, into]) mkdirSync(folder, { recursive: true })
  Object.assign(disk, { read: [], more: 0, opened: [], full: '', held: new Map() })
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(async () => {
  await answers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const put = (path: string, text: string | Buffer, folder = home): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
const lines = (...all: object[]): string => all.map((line) => `${JSON.stringify(line)}\n`).join('')
const line = (type: string, payload: object): object => ({ timestamp: '2026-12-19T03:00:00.000Z', type, payload })
/** A rollout's first line, as Codex 0.178.0 writes it. `from`: it begins in the first bytes of that text of that rollout. */
const meta = (id: string, { from, ...more }: { from?: [id: string, text: string]; [field: string]: unknown } = {}): object => line('session_meta', {
  account_scoped: true, session_id: id, id, cwd: '/made/up', source: 'cli', model_provider: 'openai', history_mode: 'paginated', ...more,
  ...(from && { history_base: { thread_id: from[0], end_ordinal_exclusive: 9, end_byte_offset: Buffer.byteLength(from[1]) } }),
})
const subagent = (id: string, startedBy: string, more: object = {}): object => meta(id, {
  source: { subagent: { thread_spawn: { parent_thread_id: startedBy, depth: 1, agent_nickname: 'Scout' } } }, parent_thread_id: startedBy, agent_nickname: 'Scout', ...more,
})
const said = (text: string): object => line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
/** The two ways Codex names a subagent it started. */
const answered = (id: string): object => line('response_item', { type: 'function_call_output', call_id: `call-${id}`, output: JSON.stringify({ agent_id: id, nickname: 'Scout' }) })
const started = (id: string): object => line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: `call-${id}`, kind: 'started', agent_thread_id: id, agent_path: '/root/scout' } })
/** What Codex writes after the last answer. */
const kept = [line('token_usage_record', { total: 1 }), line('event_msg', { type: 'token_count', info: null }), line('event_msg', { type: 'task_complete', turn_id: '1' })]

/** Every file below [folder], with what it holds. */
const tree = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
  .map((path) => [relative(folder, path).split(sep).join('/'), readFileSync(path, 'latin1')]))
const files = (transcript = join(home, at(ID)), id = ID) => codexFiles(home, into, transcript, id)
/** What comes, from the account's folder on, the conversation's own first: each is the same one of the first by the links there are. */
const coming = async (...asked: Parameters<typeof files>): Promise<string[]> => {
  const { transcript, others } = await files(...asked)
  return [transcript, ...others].map(({ from, to }) => {
    const path = relative(into, to)
    expect(from).toBe(realpathSync(join(home, path)))
    return path.split(sep).join('/')
  })
}
const copied = async (): Promise<unknown> => copySession(await files())
/** A link to a folder: on Windows a junction, which anyone there may make. */
const linkFolder = (to: string, path: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(to, path, 'junction')
}

it('the rollout arrives byte for byte at the same dated place, and no other one, nor the login', async () => {
  put(at(ID), Buffer.concat([Buffer.from(lines(meta(ID), said('xin chào'))), randomFillSync(Buffer.allocUnsafe(1000))]))
  const expected = tree(home)
  for (const path of ['auth.json', 'config.toml', 'history.jsonl', 'state_5.sqlite', at(OTHER), `${DAY}/notes.txt`]) put(path, lines(meta(OTHER)))
  expect(await copied()).toMatchObject({ ok: true })
  expect(Object.keys(expected)).toEqual([at(ID)])
  expect(tree(into)).toEqual(expected)
  expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 1 files · 0\.0 MB · \d+ ms$/)])
})

describe('a conversation that begins in another rollout', () => {
  const first = lines(meta(FIRST), said('1'))
  const parent = lines(meta(PARENT, { forked_from_id: FIRST, from: [FIRST, first] }), said('2'))
  const fork = lines(meta(ID, { forked_from_id: PARENT, from: [PARENT, parent] }), said('3'))

  it('a fork brings its parent, and that one\'s parent, each from its own day', async () => {
    const all = { [at(ID)]: fork, [at(PARENT, 'sessions/2026/11/02')]: parent, [at(FIRST, 'sessions/2025/01/30')]: first }
    for (const [path, text] of Object.entries(all)) put(path, text)
    expect(await coming()).toEqual(Object.keys(all))
    expect(await copied()).toMatchObject({ ok: true, bytes: fork.length })
    expect(tree(into)).toEqual(all)
  })

  // Forked at a turn of the first: it reads nothing of the one it was made from.
  it('a fork of a fork that begins in the first brings that one alone', async () => {
    put(at(ID), lines(meta(ID, { forked_from_id: PARENT, from: [FIRST, first] })))
    put(at(FIRST), first)
    expect(await coming()).toEqual([at(ID), at(FIRST)])
  })

  it('a fork that holds its whole history needs no parent', async () => {
    put(at(ID), lines(meta(ID, { forked_from_id: PARENT, history_mode: 'legacy' }), meta(PARENT), said('1')))
    expect(await coming()).toEqual([at(ID)])
  })

  // Codex then goes on in a new rollout under the same id, and the one before it stays.
  it('one whose earlier prompt was edited, twice, brings the rollouts it had before', async () => {
    const [once, twice] = [idOf(0x2000), idOf(0x2001)]
    const second = lines(meta(ID, { from: [ID, first] }), said('2'))
    put(at(ID), lines(meta(ID), said('1')))
    put(at(ID, DAY, once), second)
    put(at(ID, DAY, twice), lines(meta(ID, { from: [once, second] }), said('3')))
    expect(await coming(join(home, at(ID, DAY, twice)))).toEqual([at(ID, DAY, twice), at(ID, DAY, once), at(ID)])
  })

  // Each edit of the newest prompt begins another.
  it('1,000 come, and one more is refused: it would go on without its beginning', async () => {
    const chain = Array.from({ length: 1002 }, (_, i) => i ? idOf(i) : ID)
    const hold = (i: number, parent?: string): void => { disk.held.set(join(home, at(chain[i])), Buffer.from(lines(meta(chain[i], parent ? { from: [parent, ''] } : {})))) }
    mkdirSync(join(home, DAY), { recursive: true })
    disk.fd = openSync(process.execPath, 'r')
    for (const i of chain.keys()) hold(i, i < 1000 ? chain[i + 1] : undefined)
    const { others } = await files()
    expect(others.map(({ from }) => relative(home, from).split(sep).join('/'))).toEqual(chain.slice(1, 1001).map((id) => at(id)))
    hold(1000, chain[1001])
    await expect(files()).rejects.toMatchObject({ code: 'TOO_MANY_PARENTS' })
    closeSync(disk.fd)
  })

  it('a circle ends', async () => {
    put(at(ID), lines(meta(ID, { from: [PARENT, ''] })))
    put(at(PARENT), lines(meta(PARENT, { from: [ID, ''] })))
    expect(await coming()).toEqual([at(ID), at(PARENT)])
  })

  it('a parent already there that went on by itself after the fork stays; one that differs before that is another copy', async () => {
    put(at(ID), fork)
    put(at(PARENT), parent + lines(said('ours, later')))
    put(at(FIRST), first)
    const theirs = parent + lines(said('theirs, later'))
    put(at(PARENT), theirs, into)
    expect(await copied()).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({ [at(ID)]: fork, [at(PARENT)]: theirs, [at(FIRST)]: first })

    rmSync(join(into, at(ID)))
    put(at(PARENT), lines(meta(PARENT, { forked_from_id: FIRST, from: [FIRST, first] }), said('theirs')), into)
    const before = tree(into)
    expect(await copied()).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual(before)
  })

  it('a parent that was archived is found there, and comes to the same place', async () => {
    put(at(ID), fork)
    put(at(PARENT, 'archived_sessions'), parent)
    put(at(FIRST, 'archived_sessions'), first)
    expect(await coming()).toEqual([at(ID), at(PARENT, 'archived_sessions'), at(FIRST, 'archived_sessions')])
  })

  describe.each([['there', DAY, 'archived_sessions'], ['here', 'archived_sessions', DAY]])('that was archived %s alone', (_, here, there) => {
    beforeEach(() => {
      put(at(ID), fork)
      put(at(PARENT, here), parent + lines(said('ours, later')))
      put(at(FIRST), first)
    })

    it.each([['went on by itself after the fork', parent + lines(said('theirs, later'))], ['ends where the fork begins', parent]])(
      'stays where it is when it %s', async (_, theirs) => {
        put(at(PARENT, there), theirs, into)
        expect(await copied()).toMatchObject({ ok: true })
        expect(tree(into)).toEqual({ [at(ID)]: fork, [at(PARENT, there)]: theirs, [at(FIRST)]: first })
      })

    it('is replaced where it is when it ends before that', async () => {
      put(at(PARENT, there), lines(meta(PARENT, { forked_from_id: FIRST, from: [FIRST, first] })), into)
      expect(await copied()).toMatchObject({ ok: true })
      expect(tree(into)).toEqual({ [at(ID)]: fork, [at(PARENT, there)]: parent + lines(said('ours, later')), [at(FIRST)]: first })
    })

    it('is another copy when it differs before that', async () => {
      put(at(PARENT, there), lines(meta(PARENT, { forked_from_id: FIRST, from: [FIRST, first] }), said('theirs')), into)
      const before = tree(into)
      expect(await copied()).toEqual({ ok: false, why: 'other_copy' })
      expect(tree(into)).toEqual(before)
    })
  })

  it('one that is in both folders is the one that is not archived', async () => {
    // The search for the parent goes through both.
    put(at(ID), lines(meta(ID, { from: [PARENT, ''] })))
    put(at(PARENT, 'archived_sessions'), lines(meta(PARENT, { from: [FIRST, ''] })))
    for (const folder of [DAY, 'archived_sessions']) put(at(FIRST, folder), lines(meta(FIRST)))
    expect(await coming()).toEqual([at(ID), at(PARENT, 'archived_sessions'), at(FIRST)])
  })

  it.each([
    ['is missing', () => {}, 'PARENT_MISSING'],
    ['holds another conversation', () => put(at(PARENT), lines(meta(OTHER))), 'NOT_THE_SESSION'],
    ['has a first line that can\'t be read', () => put(at(PARENT), parent.slice(0, 40)), 'NOT_THE_SESSION'],
    ['has a first line too long to read', () => put(at(PARENT), lines(meta(PARENT, { more: 'x'.repeat(1024 * 1024) }))), 'NOT_THE_SESSION'],
    ['is a folder', () => mkdirSync(join(home, at(PARENT))), 'PARENT_MISSING'],
  ])('fails before anything is copied when the parent %s', async (_, make, code) => {
    put(at(ID), fork)
    put(at(FIRST), first)
    make()
    await expect(files()).rejects.toMatchObject({ code })
    expect(tree(into)).toEqual({})
  })

  describe('that Codex compressed', () => {
    const packed = (text: string): Buffer => zstdCompressSync(Buffer.from(text))
    const long = parent + lines(...Array.from({ length: 2000 }, (_, i) => said(`${i} ${'lời nói '.repeat(40)}`)))

    it('comes as it is, and the one it begins in is known', async () => {
      put(at(ID), fork)
      put(`${at(PARENT)}.zst`, packed(long))
      put(at(FIRST), first)
      expect(await coming()).toEqual([at(ID), `${at(PARENT)}.zst`, at(FIRST)])
      expect(logged).toEqual([])
      expect(disk.opened.map(({ fd }) => fd)).toEqual([-1])
      expect(await copied()).toMatchObject({ ok: true })
      expect(tree(into)).toEqual(tree(home))
      // The same one again is as good.
      expect(await copied()).toMatchObject({ ok: true, total: 0 })
    })

    it('is another copy when the one there differs, or is kept in another way', async () => {
      put(at(ID), fork)
      put(`${at(PARENT)}.zst`, packed(long))
      put(at(FIRST), first)
      put(`${at(PARENT)}.zst`, Buffer.concat([packed(long), packed(lines(said('theirs')))]), into)
      const before = tree(into)
      expect(await copied()).toEqual({ ok: false, why: 'other_copy' })
      expect(tree(into)).toEqual(before)
      for (const folder of [DAY, 'archived_sessions']) {
        rmSync(join(into, 'sessions'), { recursive: true, force: true })
        put(at(PARENT, folder), long, into)
        await expect(files()).rejects.toMatchObject({ code: 'OTHER_COPY' })
      }
    })

    it('is as good where it was archived', async () => {
      put(at(ID), fork)
      put(`${at(PARENT)}.zst`, packed(long))
      put(at(FIRST), first)
      put(`${at(PARENT, 'archived_sessions')}.zst`, packed(long), into)
      expect(await copied()).toMatchObject({ ok: true })
      expect(Object.keys(tree(into)).sort()).toEqual([at(ID), at(FIRST), `${at(PARENT, 'archived_sessions')}.zst`].sort())
    })

    it('is passed over for a plain one beside it, as Codex reads that', async () => {
      put(at(ID), fork)
      put(at(PARENT), parent)
      put(`${at(PARENT)}.zst`, 'made-up')
      put(at(FIRST), first)
      expect(await coming()).toEqual([at(ID), at(PARENT), at(FIRST)])
    })

    it.each([
      ['no such file at all', Buffer.from('made-up')],
      ['cut before its first line ends', packed(long).subarray(0, 60)],
      ['one whose first line is too long', packed(lines(meta(PARENT, { more: 'x'.repeat(1024 * 1024) })))],
      ['empty', Buffer.alloc(0)],
    ])('fails before anything is copied when it is %s', async (_, bytes) => {
      put(at(ID), fork)
      put(`${at(PARENT)}.zst`, bytes)
      await expect(files()).rejects.toMatchObject({ code: 'NOT_THE_SESSION' })
    })
  })
})

describe('the conversation\'s subagents', () => {
  const [one, two, deep] = [idOf(0x2001), idOf(0x2002), idOf(0x2003)]

  it('come too, and theirs, the newest first, however Codex names them', async () => {
    put(at(ID), lines(meta(ID), answered(one), started(two), said('done')))
    put(at(one), lines(subagent(one, ID), said('1')))
    put(at(two), lines(subagent(two, ID), answered(deep)))
    put(at(deep), lines(subagent(deep, two)))
    put(`${DAY}/notes.txt`, 'made-up')
    expect(await coming()).toEqual([at(ID), at(two), at(deep), at(one)])
    expect(logged).toEqual([])
  })

  // It holds the conversation so far, with the names of those before it.
  it('one that was given the conversation brings none twice, and needs no parent', async () => {
    put(at(ID), lines(meta(ID), answered(one), answered(two)))
    put(at(one), lines(subagent(one, ID)))
    put(at(two), lines(subagent(two, ID, { forked_from_id: ID }), meta(ID), answered(one)))
    expect(await coming()).toEqual([at(ID), at(two), at(one)])
    expect(logged).toEqual([])
  })

  it('those of before an earlier prompt was edited come, not those that went with the edit, nor those of a fork\'s parent', async () => {
    const before = lines(meta(ID), said('lời nói'), answered(one)), edited = idOf(0x3000)
    put(at(ID), before + lines(answered(two)))
    put(at(ID, DAY, edited), lines(meta(ID, { from: [ID, before] })))
    for (const id of [one, two]) put(at(id), lines(subagent(id, ID)))
    expect(await coming(join(home, at(ID, DAY, edited)))).toEqual([at(ID, DAY, edited), at(ID), at(one)])

    put(at(OTHER), lines(meta(OTHER, { from: [ID, before] })))
    expect(await coming(join(home, at(OTHER)), OTHER)).toEqual([at(OTHER), at(ID)])
    expect(logged).toEqual([])
  })

  it('256 come, the newest; the rest and those that are missing are left out and counted', async () => {
    const ids = Array.from({ length: 259 }, (_, i) => idOf(0x2000 + i))
    const gone = [idOf(0x4000), idOf(0x4001)]
    put(at(ID), lines(meta(ID), ...[...gone, ...ids.filter((_, i) => i % 2), ...ids.filter((_, i) => !(i % 2))].map(started)))
    for (const id of ids) put(at(id), lines(subagent(id, ID)))
    expect(await coming()).toEqual([at(ID), ...ids.slice(3).reverse().map((id) => at(id))])
    expect(logged).toEqual(['[accounts] codex session · subagents left out: missing 2, past 256 3'])
  })

  it('one already there and longer stays, and a shorter one is replaced', async () => {
    const ours = [one, two].map((id) => lines(subagent(id, ID), said('1'), said('2')))
    put(at(ID), lines(meta(ID), answered(one), answered(two)))
    put(at(one), ours[0])
    put(at(two), ours[1])
    put(at(one), ours[0] + lines(said('theirs')), into)
    put(at(two), lines(subagent(two, ID), said('1')), into)
    expect(await copied()).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({ ...tree(home), [at(one)]: ours[0] + lines(said('theirs')) })
  })

  it('one that another conversation there went on with stays, and stops no switch', async () => {
    put(at(ID), lines(meta(ID), answered(one), answered(two)))
    for (const id of [one, two]) put(at(id), lines(subagent(id, ID), said('ours')))
    put(at(one), lines(subagent(one, ID), said('theirs')), into)
    put(at(two, 'archived_sessions'), lines(subagent(two, ID)), into)
    expect(await copied()).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({
      [at(ID)]: lines(meta(ID), answered(one), answered(two)), [at(one)]: lines(subagent(one, ID), said('theirs')), [at(two, 'archived_sessions')]: lines(subagent(two, ID)),
    })
    expect(logged[0]).toBe('[accounts] codex session · subagents left out: there already 1')
  })

  it('one that Codex compressed comes as it is; its own can\'t be told, which is counted', async () => {
    put(at(ID), lines(meta(ID), answered(one)))
    put(`${at(one)}.zst`, zstdCompressSync(Buffer.from(lines(subagent(one, ID), answered(deep)))))
    put(at(deep), lines(subagent(deep, one)))
    expect(await coming()).toEqual([at(ID), `${at(one)}.zst`])
    expect(logged).toEqual(['[accounts] codex session · subagents left out: of a compressed one 1'])
  })

  // What the agent's card of an earlier subagent shows: the core's own reader finds it in the other account's folder.
  it('are where the agent\'s cards look for their details', async () => {
    put(at(ID), lines(meta(ID), answered(one)))
    put(at(one), lines(subagent(one, ID), line('response_item', { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"ls"}' })))
    expect(await copied()).toMatchObject({ ok: true })
    expect(codexSubagentResolverFor(into)(one)).toMatchObject({ agentType: 'Scout', totalToolUseCount: 1 })
  })
})

// Codex there goes on in the newest rollout the conversation has: with an older one and not the newest, it would be in that.
describe('the copy of one whose earlier prompt was edited twice can stop at each file, and the next one ends it', () => {
  const [once, twice, one] = [idOf(0x2000), idOf(0x2001), idOf(0x3000)]
  const parent = lines(meta(PARENT), said('0'))
  const first = lines(meta(ID, { forked_from_id: PARENT, from: [PARENT, parent] }), answered(one), said('1'))
  const second = lines(meta(ID, { from: [ID, first] }), said('2'))
  const own = [at(ID, DAY, twice), at(ID, DAY, once), at(ID)]
  const edited = () => files(join(home, own[0]))
  beforeEach(() => {
    const texts = [lines(meta(ID, { from: [once, second] }), said('3')), second, first]
    for (const [i, path] of own.entries()) put(path, texts[i])
    put(at(PARENT), parent)
    put(at(one), lines(subagent(one, ID), said('1')))
  })

  it.each([
    ['the parent of its first, a fork', at(PARENT), []],
    ['its subagent', at(one), []],
    ['its rollout', own[0], []],
    ['the one before', own[1], [own[0]]],
    ['its first', own[2], [own[0], own[1]]],
  ])('at %s', async (_, path, there) => {
    disk.full = join(path) // As the system spells it.
    expect(await copySession(await edited())).toEqual({ ok: false, why: 'disk' })
    const left = Object.keys(tree(into))
    expect(left.filter((each) => each.includes(ID)).sort()).toEqual([...there].sort())
    expect(left).not.toContain(path)
    disk.full = ''
    expect(await copySession(await edited())).toMatchObject({ ok: true })
    expect(tree(into)).toEqual(tree(home))
  })
})

describe('no other file can be reached', () => {
  const refused = { code: 'NOT_THE_SESSION' }

  it.each(['', '.', '..', '../auth', '..\\auth', `${ID}/../${OTHER}`, `${ID}/`, `${ID}.`, `${ID}\n`, 'auth', `x${ID}`, 'C:', OTHER])('by an id that is not its own: %j', async (id) => {
    for (const path of ['auth.json', 'auth.jsonl', at('auth'), at(OTHER)]) put(path, lines(meta('auth')))
    put(at(ID), lines(meta(ID)))
    await expect(files(undefined, id)).rejects.toMatchObject(refused)
  })

  it.each([`rollout-2026-12-19T10-00-00-${ID}.jsonl`, `other/${at(ID)}`, `sessions/${ID}.jsonl`, `${DAY}/rollout-${ID}.jsonl`, `${at(ID)}.bak`, at(`${ID}_..`), at(ID).replace('.jsonl', '.json')])(
    'by a transcript that is no rollout of it: %s', async (path) => {
      for (const each of [path, at(ID)]) put(each, lines(meta(ID)))
      await expect(files(join(home, path))).rejects.toMatchObject(refused)
    })

  it('by a transcript of another account', async () => {
    for (const folder of [home, join(root, 'third')]) put(at(ID), lines(meta(ID)), folder)
    await expect(files(join(root, 'third', at(ID)))).rejects.toMatchObject(refused)
  })

  it('by a transcript whose first line is another conversation\'s', async () => {
    put(at(ID), lines(meta(OTHER)))
    await expect(files()).rejects.toMatchObject(refused)
  })

  it.each(['../../../../auth', '..', 'auth.json', '', 7, null, { a: 1 }])('by a parent that is named so: %j', async (id) => {
    put('auth.json', 'made-up')
    put(at(ID), lines(meta(ID, { from: [id as string, ''] })))
    await expect(files()).rejects.toMatchObject({ code: 'PARENT_MISSING' })
  })

  // A tool can answer anything, a conversation's id too.
  it('by what looks like a subagent: another conversation, its subagent, or no id', async () => {
    const [hers, gone] = [idOf(0x2001), idOf(0x2002)]
    put('auth.json', 'made-up')
    put(at(OTHER), lines(meta(OTHER), answered(hers)))
    put(at(hers), lines(subagent(hers, OTHER)))
    const answer = (output: string): object => line('response_item', { type: 'function_call_output', call_id: 'c', output })
    put(at(ID), lines(meta(ID), answered(OTHER), answered(hers), answered('../auth'), answer('{"thread_id":7}'), answer('{"agent_id":'), started('/root/scout'),
      answer(`{"thread_id":"${gone}"}`), line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity' } })) + '{"type":"SubAgentActivity"')
    expect(await coming()).toEqual([at(ID)])
    expect(logged).toEqual(['[accounts] codex session · subagents left out: missing 4, not its own 2'])
  })

  it('by a link in the folders of the rollouts', async () => {
    const own = lines(meta(ID, { from: [PARENT, ''] }))
    put(at(ID), own)
    put(at(PARENT, 'elsewhere'), lines(meta(PARENT)))
    linkFolder(join(home, 'elsewhere'), join(home, 'sessions', '2025'))
    if (canLinkFiles) symlinkSync(join(home, at(PARENT, 'elsewhere')), join(home, at(PARENT)))
    await expect(files()).rejects.toMatchObject({ code: 'PARENT_MISSING' })
    linkFolder(join(home, 'elsewhere'), join(home, 'sessions', '2024'))
    put(at(ID, 'elsewhere'), own)
    await expect(files(join(home, at(ID, 'sessions/2024')))).rejects.toMatchObject(refused)
  })

  it.skipIf(!canLinkFiles)('by the transcript being a link', async () => {
    put('auth.json', lines(meta(ID)))
    mkdirSync(join(home, DAY), { recursive: true })
    symlinkSync(join(home, 'auth.json'), join(home, at(ID)))
    expect(await copied()).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual({})
  })
})

// Codex makes its dated folders itself, and looks for a rollout through no link in them.
describe('a link, or a file, at a dated folder\'s place in the other account', () => {
  const own = lines(meta(ID, { from: [PARENT, ''] }), answered(OTHER))
  const places: [string, string, (path: string) => void][] = ['2026', '2026/12', '2026/12/19'].flatMap((day) => [
    [day, 'a link', (path) => { linkFolder(join(root, 'elsewhere'), path) }],
    [day, 'a link that leads nowhere', (path) => { linkFolder(join(root, 'gone'), path) }],
    [day, 'a file', (path) => { put(relative(into, path), 'theirs', into) }],
  ])
  beforeEach(() => {
    put('1.txt', 'theirs', join(root, 'elsewhere'))
    put(at(ID), own)
    put(at(PARENT, 'sessions/2025/01/30'), lines(meta(PARENT)))
    put(at(OTHER, 'sessions/2027/01/01'), lines(subagent(OTHER, ID)))
  })

  it.each(places)('on the conversation\'s way, %s %s: nothing is written', async (day, _, make) => {
    make(join(into, 'sessions', day))
    const before = tree(into)
    await expect(files()).rejects.toMatchObject({ code: 'NO_FOLDER_THERE' })
    expect([tree(into), tree(join(root, 'elsewhere')), existsSync(join(root, 'gone'))]).toEqual([before, { '1.txt': 'theirs' }, false])
  })

  it('on the way of one that it begins in: nothing is written, as Codex can\'t go on without it', async () => {
    linkFolder(join(root, 'elsewhere'), join(into, 'sessions/2025/01'))
    await expect(files()).rejects.toMatchObject({ code: 'NO_FOLDER_THERE' })
  })

  it('on a subagent\'s way: that one is left out and counted', async () => {
    linkFolder(join(root, 'elsewhere'), join(into, 'sessions/2027'))
    expect(await copied()).toMatchObject({ ok: true })
    expect(tree(join(root, 'elsewhere'))).toEqual({ '1.txt': 'theirs' })
    // The link's own file shows through it.
    expect(Object.keys(tree(into)).sort()).toEqual([at(PARENT, 'sessions/2025/01/30'), at(ID), 'sessions/2027/1.txt'])
    expect(logged[0]).toBe('[accounts] codex session · subagents left out: no folder there 1')
  })
})

// As people keep them on another disk, or in a folder with their dotfiles.
it('folders reached by another path are the accounts\': each a link, or where it keeps its rollouts', async () => {
  put(at(ID), lines(meta(ID, { from: [PARENT, ''] })))
  put(at(PARENT, 'archived_sessions'), lines(meta(PARENT)))
  for (const name of ['sessions', 'archived_sessions']) {
    renameSync(join(home, name), join(root, name))
    linkFolder(join(root, name), join(home, name))
  }
  const real = home
  home = join(root, 'linked')
  linkFolder(real, home)
  mkdirSync(join(root, 'kept'))
  linkFolder(join(root, 'kept'), join(into, 'sessions'))
  for (const transcript of [join(home, at(ID)), join(root, at(ID))]) {
    const { transcript: own, others } = await files(transcript)
    expect([own, ...others]).toEqual([
      { from: join(root, at(ID)), to: join(root, 'kept', relative('sessions', at(ID))) },
      { from: join(root, at(PARENT, 'archived_sessions')), to: join(into, at(PARENT, 'archived_sessions')), upTo: 0 },
    ])
  }
})

// Codex goes on in the rollout it last had there, so after the copy it would be in that one, under the same id.
describe('another rollout of the conversation in the other account', () => {
  const [once, twice] = [idOf(0x2000), idOf(0x2001)]
  const first = lines(meta(ID), said('1'))
  beforeEach(() => {
    put(at(ID), first)
    put(at(ID, DAY, once), lines(meta(ID, { from: [ID, first] })))
  })
  const edited = () => files(join(home, at(ID, DAY, once)))

  it.each([
    ['from before the prompt was edited here', at(ID)],
    ['with another edit there', at(ID, DAY, twice)],
    ['that was archived there', at(ID, 'archived_sessions', once)],
    ['that was compressed there', `${at(ID, DAY, once)}.zst`],
  ])('%s is another copy', async (_, path) => {
    put(path, first, into)
    await expect(edited()).rejects.toMatchObject({ code: 'OTHER_COPY' })
    expect(Object.keys(tree(into))).toEqual([path])
  })

  it('is none when the newest there is this one', async () => {
    put(at(ID), first, into)
    put(at(ID, DAY, once), lines(meta(ID, { from: [ID, first] })), into)
    expect(await copySession(await edited())).toMatchObject({ ok: true, total: 0 })
  })

})

it('an account folder that is gone is not made again', async () => {
  put(at(ID), lines(meta(ID)))
  rmSync(into, { recursive: true })
  await expect(files()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(existsSync(into)).toBe(false)
})

describe('a rollout is looked for by its id', () => {
  const days = Array.from({ length: 28 }, (_, i) => `sessions/2026/11/${`${i + 1}`.padStart(2, '0')}`)
  const read = (): string[] => disk.read.filter((path) => path.startsWith(home)).map((path) => relative(home, path).split(sep).join('/'))

  it('in one walk for all of them, the newest folder first, and no further than the last of them', async () => {
    const parents = [idOf(1), idOf(2)], subagents = [idOf(0x2001), idOf(0x2002)]
    put(at(ID), lines(meta(ID, { from: [parents[0], ''] }), ...subagents.map(answered)))
    put(at(parents[0], days[9]), lines(meta(parents[0], { from: [parents[1], ''] })))
    put(at(parents[1], days[19]), lines(meta(parents[1])))
    for (const id of subagents) put(at(id), lines(subagent(id, ID)))
    for (const [i, day] of days.entries()) put(at(idOf(0x500 + i), day), 'made-up')
    expect(await coming()).toHaveLength(5)
    expect(read()).toEqual(['sessions', 'sessions/2026', 'sessions/2026/12', DAY, 'sessions/2026/11', ...days.slice(9).reverse()])
  })

  it('not at all when the conversation names none', async () => {
    put(at(ID), lines(meta(ID)))
    expect(await coming()).toEqual([at(ID)])
    expect(read()).toEqual([])
  })

  it('past 100,000 names it is as if it were not there', async () => {
    put(at(ID), lines(meta(ID, { from: [PARENT, ''] })))
    put(at(PARENT, days[0]), lines(meta(PARENT)))
    expect(await coming()).toHaveLength(2)
    disk.more = 100_000
    await expect(files()).rejects.toMatchObject({ code: 'PARENT_MISSING' })
  })
})

describe('what is talk', () => {
  const ours = lines(meta(ID), said('1'), ...kept, said('2'))

  it('none of the lines it adds after an answer: an older copy with them is replaced', async () => {
    put(at(ID), ours)
    put(at(ID), lines(meta(ID), said('1'), ...[...kept].reverse()), into)
    expect(await copied()).toMatchObject({ ok: true, bytes: ours.length })
    expect(tree(into)).toEqual({ [at(ID)]: ours })
  })

  it.each([
    ['a turn of its own after them', lines(...kept, said('theirs'))],
    ['a compaction of its own', lines(line('compacted', { message: '' }))],
    ['half a line', JSON.stringify(said('theirs')).slice(0, 60)],
  ])('is %s: that copy stays', async (_, more) => {
    const there = lines(meta(ID), said('1')) + more
    put(at(ID), ours)
    put(at(ID), there, into)
    expect(await copied()).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ [at(ID)]: there })
  })

  it('no empty line, nor one that is JSON of another shape', async () => {
    put(at(ID), ours)
    const { isTalk } = await files()
    expect(['', ' \r', 'null', '1', '[]', '{"payload":{"type":"response_item"}}'].map(isTalk)).toEqual([false, false, false, false, false, false])
    expect(['{"type":"response_item"}\r', '{"type":"compacted"}', '{"type":"event_msg"', 'made-up'].map(isTalk)).toEqual([true, true, true, true])
  })
})

describe('a disk that does not answer', () => {
  it.each([['the account\'s folder', () => home], ['the other one\'s', () => into], ['a parent\'s', () => join(home, 'archived_sessions')]])(
    'is given up, and not asked again for another conversation: %s', async (_, silent) => {
      for (const id of [ID, OTHER]) put(at(id), lines(meta(id, { from: [PARENT, ''] })))
      mkdirSync(join(home, 'archived_sessions'))
      silentDisk.path = silent()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const asked = files().catch((error) => error)
      await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(LOOK_MS)
      expect(await asked).toMatchObject({ code: 'ETIMEDOUT' })
      await expect(files(join(home, at(OTHER)), OTHER)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
      expect(silentDisk.asked).toHaveLength(1)
    })

  it('is given up at a compressed one too, which is closed once it was opened', async () => {
    put(at(ID), lines(meta(ID, { from: [PARENT, ''] })))
    put(`${at(PARENT)}.zst`, zstdCompressSync(Buffer.from(lines(meta(PARENT)))))
    Object.assign(silentDisk, { path: join(home, `${at(PARENT)}.zst`), asks: ['open'] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked = files().catch((error) => error)
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await asked).toMatchObject({ code: 'ETIMEDOUT' })
    await answers()
    await vi.waitFor(() => expect(disk.opened.map(({ fd }) => fd)).toEqual([-1]))
  })
})
