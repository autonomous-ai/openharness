import { randomFillSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { notAFile } from '../testing/notAFile.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { claudeFiles } from './claudeFiles.js'
import { copySession } from './copy.js'

/** What happens before a folder is read, or what it is said to hold. */
const disk = vi.hoisted(() => ({ reading: (_path: string): string[] | void => {} }))
vi.mock('node:fs/promises', async (real) => {
  const fs = (await import('../testing/silentDisk.js')).withSilentDisk(await real())
  const readdir = fs.readdir as unknown as (path: string, options?: object) => Promise<string[]>
  return { ...fs, readdir: async (path: string, options?: object) => disk.reading(path) ?? readdir(path, options) }
})

const ID = '0f0e0d0c-1111-4222-8333-444455556666'
const OTHER = '0f0e0d0c-1111-4222-8333-444455557777'
const PROJECT = '-made-up-project'
const CHAT = `projects/${PROJECT}/${ID}`
let root = '', home = '', into = ''
let logged: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-claude-files-')))
  home = join(root, 'Công ty của tôi', '.claude')
  into = join(root, 'tài khoản hai')
  for (const folder of [home, into]) mkdirSync(folder, { recursive: true })
  disk.reading = () => {}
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
const said = (uuid: string): object => ({ type: 'assistant', uuid, sessionId: ID, message: { content: 'made-up' } })
/** Every file below [folder], with what it holds. */
const tree = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => [join(entry.parentPath, entry.name), entry] as const)
  .map(([path]) => [relative(folder, path).split(sep).join('/'), readFileSync(path, 'latin1')]))
const files = (transcript = join(home, `${CHAT}.jsonl`), id = ID) => claudeFiles(home, into, transcript, id)
/** What comes, from the account's folder on: each is the same one of the first by the links there are. */
const coming = async (...asked: Parameters<typeof files>): Promise<string[]> => {
  const { transcript, others } = await files(...asked)
  return [transcript, ...others].map(({ from, to }) => {
    const path = relative(into, to)
    expect(from).toBe(realpathSync(join(home, path)))
    return path.split(sep).join('/')
  }).sort()
}
/** A link to a folder: on Windows a junction, which anyone there may make. */
const linkFolder = (to: string, path: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(to, path, 'junction')
}

it('a conversation arrives byte for byte, with its subagents, large results, tasks and earlier files, and no other one\'s', async () => {
  const bytes = (): Buffer => randomFillSync(Buffer.allocUnsafe(1000))
  const session = [`${CHAT}.jsonl`, `${CHAT}/subagents/agent-1.jsonl`, `${CHAT}/subagents/agent-1.meta.json`, `${CHAT}/subagents/made/up/agent-2.jsonl`,
    `${CHAT}/tool-results/kết quả 1.txt`, `tasks/${ID}/1.json`, `file-history/${ID}/0123456789abcdef@v1`]
  for (const path of session) put(path, bytes())
  const expected = tree(home)
  for (const path of ['.credentials.json', 'settings.json', 'history.jsonl', 'tasks/of-nobody.json', `${CHAT}/.credentials.json`,
    `projects/${PROJECT}/settings.json`, ...session.map((path) => path.replace(ID, OTHER))]) put(path, 'made-up')

  expect(await copySession(await files())).toMatchObject({ ok: true, bytes: 1000, total: 7000 })
  expect(Object.keys(expected)).toHaveLength(7)
  expect(tree(into)).toEqual(expected)
  expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 7 files · 0\.0 MB · \d+ ms$/)])
})

it('a conversation with nothing beside it is its transcript alone', async () => {
  put(`${CHAT}.jsonl`, lines(said('1')))
  expect(await coming()).toEqual([`${CHAT}.jsonl`])
  expect(logged).toEqual([])
})

// The engine's locks on its tasks are folders that come and go.
it('a folder that goes before it is read was not there', async () => {
  for (const path of [`${CHAT}.jsonl`, `tasks/${ID}/1.json`, `tasks/${ID}/1.json.lock/made-up`]) put(path, 'made-up')
  disk.reading = (path) => { if (path.endsWith('.lock')) rmSync(path, { recursive: true }) }
  expect(await coming()).toEqual([`${CHAT}.jsonl`, `tasks/${ID}/1.json`])
})

// A copy into this folder that was cut short, of the same conversation on its way back.
it('a half file stays', async () => {
  for (const path of [`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`, `${CHAT}/tool-results/1.txt.harness-part`]) put(path, 'made-up')
  expect(await coming()).toEqual([`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`])
})

// Claude Code removes the file of a task that is deleted, and all of them soon after the last is done. The highest number it
// removed stays in `.highwatermark`, also with no task left (2.1.353).
describe('a task that is done here', () => {
  const tasks = (folder = into): string[] => Object.keys(tree(folder)).filter((path) => path.startsWith(`tasks/${ID}/`) && path.endsWith('.json')).map((path) => path.slice(`tasks/${ID}/`.length)).sort()
  const removedUpTo = (last: number, folder = home): void => put(`tasks/${ID}/.highwatermark`, `${last}`, folder)
  beforeEach(() => {
    put(`${CHAT}.jsonl`, lines(said('1'), said('2')))
    put(`${CHAT}.jsonl`, lines(said('1')), into)
    for (const name of ['1.json', '2.json', '10.json']) put(`tasks/${ID}/${name}`, 'old', into)
  })

  it.each([
    ['one is', 10, ['2.json', '11.json'], ['11.json', '2.json']],
    ['all are', 10, [], []],
    ['all are, but for one made there later', 2, [], ['10.json']],
  ])('does not come back on the other account: %s', async (_, last, ours, left) => {
    removedUpTo(last)
    for (const name of ours) put(`tasks/${ID}/${name}`, 'ours')
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(tasks()).toEqual(left)
  })

  // A person's open tasks would be lost for good, where a done one that comes back is only shown again.
  it.each<[string, () => void, string[]]>([
    ['its folder here is gone', () => {}, []],
    ['its folder here is empty, as one made anew', () => mkdirSync(join(home, 'tasks', ID), { recursive: true }), []],
    ['no task was removed here yet', () => { for (const name of ['.lock', '11.json']) put(`tasks/${ID}/${name}`, '') }, ['11.json']],
  ])('is not known: each there stays when %s', async (_, make, more) => {
    make()
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(tasks()).toEqual(['1.json', '10.json', ...more, '2.json'])
  })

  // Gone on without them, the agent would number its tasks from 1 again, and those it removes would pass for these later.
  it('can\'t be known while all tasks here are on a disk that is not there: nothing is copied', async () => {
    linkFolder(join(root, 'gone'), join(home, 'tasks'))
    const before = tree(into)
    await expect(files()).rejects.toMatchObject({ code: 'ENOENT' })
    expect([tree(into), existsSync(join(root, 'gone'))]).toEqual([before, false])
  })

  it('is all that is removed there: no other name, no other folder\'s file, no link, and no other conversation\'s task', async () => {
    const others = [`tasks/${ID}/.highwatermark`, `tasks/${ID}/.lock`, `tasks/${ID}/a.json`, `tasks/${ID}/1.json.bak`, `tasks/${ID}/1.json.lock/1.json`, `tasks/${ID}/3.json/1.json`,
      `tasks/${OTHER}/1.json`, 'tasks/1.json', `${CHAT}/tool-results/1.json`, `file-history/${ID}/1.json`]
    for (const path of others) put(path, 'theirs', into)
    put('elsewhere.json', 'theirs', into)
    if (canLinkFiles) symlinkSync(join(into, 'elsewhere.json'), join(into, 'tasks', ID, '4.json'))
    removedUpTo(10)
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(Object.keys(tree(into)).sort()).toEqual([`${CHAT}.jsonl`, 'elsewhere.json', ...others].sort())
    expect(existsSync(join(into, 'tasks', ID, '4.json'))).toBe(canLinkFiles)
  })

  it('stays through a link in its folder\'s place there', async () => {
    removedUpTo(10)
    renameSync(join(into, 'tasks', ID), join(root, 'elsewhere'))
    linkFolder(join(root, 'elsewhere'), join(into, 'tasks', ID))
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(Object.keys(tree(join(root, 'elsewhere'))).sort()).toEqual(['1.json', '10.json', '2.json'])
  })

  it('can\'t be told from one that isn\'t when its folder here is a link: each there stays', async () => {
    for (const [name, text] of [['3.json', 'made-up'], ['.highwatermark', '10']]) put(name, text, join(root, 'elsewhere'))
    linkFolder(join(root, 'elsewhere'), join(home, 'tasks', ID))
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(tasks()).toEqual(['1.json', '10.json', '2.json'])
  })

  it('nor when that can\'t be read: nothing is copied', async () => {
    put(`tasks/${ID}/3.json`, 'ours')
    disk.reading = (path) => { if (path.startsWith(join(home, 'tasks'))) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) }
    await expect(files()).rejects.toMatchObject({ code: 'EACCES' })
  })

  it.each<[string, () => string, number, string[]]>([['here: each there stays', () => home, 2, ['1.json', '10.json', '2.json']], ['there', () => into, 1, []]])(
    'is not known when the folder goes before it is read %s', async (_, account, look, left) => {
      removedUpTo(10)
      let looks = 0
      disk.reading = (path) => { if (path === join(account(), 'tasks', ID) && ++looks === look) rmSync(path, { recursive: true }) }
      expect((await files()).done).toEqual([])
      expect([looks, tasks()]).toEqual([look, left])
    })

  it('is none when both accounts keep their tasks in one folder: what came between two looks at it is new', async () => {
    rmSync(join(into, 'tasks'), { recursive: true })
    put(`tasks/${ID}/1.json`, 'ours')
    linkFolder(join(home, 'tasks'), join(into, 'tasks'))
    let [looks, next] = [0, 2]
    // After each look but the last, one task is made, and another that is deleted at once.
    disk.reading = (path) => {
      if (!path.endsWith(ID) || ++looks === 3) return
      const names = readdirSync(path)
      put(`tasks/${ID}/${next}.json`, 'new')
      removedUpTo(next + 1)
      next += 2
      return names
    }
    expect((await files()).done).toEqual([])
    expect([looks, tasks(home)]).toEqual([3, ['1.json', '2.json', '4.json']])
  })
})

describe('no other file can be reached', () => {
  const refused = { code: 'NOT_THE_SESSION' }

  it.each(['', '.', '..', '../settings', '..\\settings', `${ID}/../${OTHER}`, `${ID}/`, `${ID}.`, `${ID}\n`, 'settings', `x${ID}`, 'C:'])('by an id that is none: %j', async (id) => {
    for (const path of ['settings.jsonl', `projects/settings.jsonl`, `${CHAT}.jsonl`, `projects/${PROJECT}/settings.jsonl`]) put(path, 'made-up')
    await expect(files(join(home, 'projects', PROJECT, `${id}.jsonl`), id)).rejects.toMatchObject(refused)
    await expect(files(undefined, id)).rejects.toMatchObject(refused)
  })

  it.each([`projects/${PROJECT}/${OTHER}.jsonl`, `projects/${PROJECT}/${ID}.json`, `projects/${ID}.jsonl`, `projects/${PROJECT}/deep/${ID}.jsonl`, `other/${PROJECT}/${ID}.jsonl`,
    `${ID}.jsonl`, 'settings.json'])('by a transcript that is not where this one\'s is: %s', async (path) => {
    for (const each of [path, `${CHAT}.jsonl`]) put(each, 'made-up')
    await expect(files(join(home, path))).rejects.toMatchObject(refused)
  })

  it('by a transcript of another account', async () => {
    put(`${CHAT}.jsonl`, 'made-up', join(root, 'third'))
    put(`${CHAT}.jsonl`, 'made-up')
    await expect(files(join(root, 'third', `${CHAT}.jsonl`))).rejects.toMatchObject(refused)
  })

  // Claude Code makes none there. As a link, both accounts would write in one file; as what it leads to, it can be a login.
  it('by a link in the session\'s folders: it is left out and counted', async () => {
    put(`${CHAT}.jsonl`, lines(said('1')))
    put(`${CHAT}/subagents/agent-1.jsonl`, 'ours')
    put(`projects/${PROJECT}/${OTHER}/tool-results/1.txt`, 'theirs')
    put('.credentials.json', 'made-up')
    linkFolder(join(home, `projects/${PROJECT}/${OTHER}/tool-results`), join(home, CHAT, 'tool-results'))
    linkFolder(home, join(home, CHAT, 'subagents', 'up'))
    linkFolder(join(root, 'gone'), join(home, 'tasks', ID))
    if (canLinkFiles) symlinkSync(join(home, '.credentials.json'), join(home, CHAT, 'subagents', 'agent-2.jsonl'))
    expect(await coming()).toEqual([`${CHAT}.jsonl`, `${CHAT}/subagents/agent-1.jsonl`])
    expect(logged).toEqual([`[accounts] claude session · left out link ${canLinkFiles ? 4 : 3}`])
  })

  it('by the session\'s folder being a link itself', async () => {
    put(`${CHAT}.jsonl`, lines(said('1')))
    put(`projects/${PROJECT}/${OTHER}/tool-results/1.txt`, 'theirs')
    linkFolder(join(home, `projects/${PROJECT}/${OTHER}`), join(home, CHAT))
    expect(await coming()).toEqual([`${CHAT}.jsonl`])
    expect(logged).toEqual(['[accounts] claude session · left out link 1'])
  })

  it('through a link in its place in the other account\'s folder', async () => {
    put(`${CHAT}.jsonl`, lines(said('1')))
    put(`${CHAT}/tool-results/1.txt`, 'ours')
    put(`file-history/${ID}/a@v1`, 'ours')
    put(`tasks/${ID}/1.json`, 'ours')
    put('1.txt', 'theirs', join(root, 'elsewhere'))
    linkFolder(join(root, 'elsewhere'), join(into, CHAT))
    linkFolder(join(root, 'elsewhere'), join(into, 'file-history', ID))
    put(`tasks/${ID}`, 'no folder', into)
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(tree(join(root, 'elsewhere'))).toEqual({ '1.txt': 'theirs' })
    expect(logged[0]).toBe('[accounts] claude session · left out no folder there 3')
  })

  it.skipIf(process.platform === 'win32')('that is no file or folder: it is left out and counted', async () => {
    for (const path of [`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`]) put(path, 'made-up')
    notAFile(join(home, CHAT, 'tool-results', 'pipe'))
    expect(await coming()).toEqual([`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`])
    expect(logged).toEqual(['[accounts] claude session · left out no file 1'])
  })
})

// As people keep them on another disk, or in a folder with their dotfiles.
describe('a folder reached by another path', () => {
  beforeEach(() => {
    for (const path of [`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`, `tasks/${ID}/1.json`]) put(path, 'made-up')
  })
  const all = [`${CHAT}.jsonl`, `${CHAT}/tool-results/1.txt`, `tasks/${ID}/1.json`]

  it('is the account\'s: its folder a link', async () => {
    const real = home
    home = join(root, 'linked')
    linkFolder(real, home)
    expect([await coming(), await coming(join(real, `${CHAT}.jsonl`))]).toEqual([all, all])
  })

  it('is the account\'s: where it keeps all its conversations, or its tasks, a link', async () => {
    for (const name of ['projects', 'tasks']) {
      renameSync(join(home, name), join(root, name))
      linkFolder(join(root, name), join(home, name))
    }
    expect([await coming(), await coming(join(root, `${CHAT}.jsonl`))]).toEqual([all, all])
  })

  // Nothing is ever removed for what is missing there, as it is for tasks.
  it('is left out where that leads nowhere and it keeps only earlier versions of files', async () => {
    linkFolder(join(root, 'gone'), join(home, 'file-history'))
    expect(await coming()).toEqual(all)
  })

  it('is the other account\'s too: each file is where it keeps them', async () => {
    mkdirSync(join(root, 'kept', 'chats'), { recursive: true })
    linkFolder(join(root, 'kept'), join(into, 'tasks'))
    linkFolder(join(root, 'kept', 'chats'), join(into, 'projects', PROJECT))
    const { transcript, others } = await files()
    expect([transcript, ...others].map(({ to }) => relative(join(root, 'kept'), to).split(sep).join('/')))
      .toEqual([`chats/${ID}.jsonl`, `chats/${ID}/tool-results/1.txt`, `${ID}/1.json`])
    expect(await copySession(await files())).toMatchObject({ ok: true })
    expect(tree(join(root, 'kept'))).toEqual({ [`chats/${ID}.jsonl`]: 'made-up', [`chats/${ID}/tool-results/1.txt`]: 'made-up', [`${ID}/1.json`]: 'made-up' })
    expect(readFileSync(join(into, `${CHAT}.jsonl`), 'utf8')).toBe('made-up')
  })
})

it('an account folder that is gone is not made again', async () => {
  put(`${CHAT}.jsonl`, 'made-up')
  rmSync(into, { recursive: true })
  await expect(files()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(existsSync(into)).toBe(false)
})

it('past 10,000 files and folders in one of its three folders, the rest is left out and counted', async () => {
  const all = [`${CHAT}.jsonl`, `${CHAT}/tool-results/first.txt`, `${CHAT}/tool-results/last.txt`, `tasks/${ID}/1.json`]
  for (const path of [...all, `${CHAT}/tool-results/past.txt`, `${CHAT}/tool-results/past-too.txt`]) put(path, 'made-up')
  // The conversation's folder is looked at, the two in it, and then what is in those. A name that isn't there counts too.
  const between = Array.from({ length: 10_000 - 3 - 2 }, (_, i) => `gone-${i}`)
  disk.reading = (path) => { if (path.endsWith('tool-results')) return ['first.txt', ...between, 'last.txt', 'past.txt', 'past-too.txt'] }
  expect(await coming()).toEqual(all)
  expect(logged).toEqual(['[accounts] claude session · left out past 10000 files 2'])
})

describe('what is talk', () => {
  // What Claude Code writes after the last answer, as it ends.
  const kept = ['last-prompt', 'mode', 'permission-mode', 'session-owner', 'atis-latch', 'api-request-route', 'cost-state', 'queue-operation']
    .map((type) => ({ type, sessionId: ID, value: 'made-up' }))
  const ours = lines(said('1'), said('2'), kept[0], said('3'))

  it('none of the lines it adds as it ends: an older copy with them is replaced', async () => {
    put(`${CHAT}.jsonl`, ours)
    put(`${CHAT}.jsonl`, lines(said('1'), said('2'), ...kept), into)
    expect(await copySession(await files())).toMatchObject({ ok: true, bytes: ours.length })
    expect(tree(into)).toEqual({ [`${CHAT}.jsonl`]: ours })
  })

  it.each([
    ['a turn of its own after them', lines(...kept, said('4'))],
    ['half a turn', `${lines(...kept)}${JSON.stringify(said('4')).slice(0, 40)}`],
  ])('is %s: that copy stays', async (_, more) => {
    const there = lines(said('1'), said('2')) + more
    put(`${CHAT}.jsonl`, ours)
    put(`${CHAT}.jsonl`, there, into)
    expect(await copySession(await files())).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ [`${CHAT}.jsonl`]: there })
  })

  it('no empty line, nor one that is JSON of another shape', async () => {
    put(`${CHAT}.jsonl`, ours)
    const { isTalk } = await files()
    expect(['', ' \r', 'null', '1', '[]', '{"message":{"uuid":"1"}}'].map(isTalk)).toEqual([false, false, false, false, false, false])
    expect(['{"uuid":"1"}\r', '{"uuid":"1"', 'made-up'].map(isTalk)).toEqual([true, true, true])
  })
})

describe('a disk that does not answer', () => {
  it.each([['the account\'s folder', () => home], ['the other one\'s', () => into], ['what is beside the transcript', () => join(home, 'tasks')]])(
    'is given up, and not asked again for another conversation: %s', async (_, silent) => {
      for (const id of [ID, OTHER]) put(`projects/${PROJECT}/${id}.jsonl`, 'made-up')
      mkdirSync(join(home, 'tasks'))
      silentDisk.path = silent()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const asked = files().catch((error) => error)
      await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(LOOK_MS)
      expect(await asked).toMatchObject({ code: 'ETIMEDOUT' })
      await expect(files(join(home, `projects/${PROJECT}/${OTHER}.jsonl`), OTHER)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
      expect(silentDisk.asked).toHaveLength(1)
    })
})
