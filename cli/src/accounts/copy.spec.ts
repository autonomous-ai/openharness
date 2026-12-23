import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { copySession, dropParts, type SessionFile, type SessionFiles } from './copy.js'

/** Each half file begun, by its own name, and what happens first: it can wait, or fail as a disk does. `looking`: what
 *  happens before a file is looked at, and `removing`: before one is removed. */
const parts = vi.hoisted(() => ({
  begun: [] as string[], first: (_name: string): unknown => undefined, looking: (_path: string): void => {}, removing: (_path: string): void => {},
}))
vi.mock('node:fs/promises', async (real) => {
  const fs = (await import('../testing/silentDisk.js')).withSilentDisk(await real())
  const open = async (...[path, ...rest]: Parameters<typeof fs.open>) => {
    const name = /([^\\/]+)\.harness-part$/.exec(`${path}`)?.[1]
    if (name) {
      parts.begun.push(name)
      await parts.first(name)
    }
    return fs.open(path, ...rest)
  }
  return {
    ...fs, open, lstat: (...args: Parameters<typeof fs.lstat>) => { parts.looking(String(args[0])); return fs.lstat(...args) },
    unlink: async (path: string) => { parts.removing(path); return fs.unlink(path) },
  }
})

const MiB = 1024 * 1024
let root = '', home = '', into = ''
let logged: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-copy-')))
  home = join(root, 'a')
  into = join(root, 'b')
  for (const folder of [home, into]) mkdirSync(folder)
  Object.assign(parts, { begun: [], first: () => undefined, looking: () => {}, removing: () => {} })
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
/** Lets go of what a test holds: one that failed meanwhile would hold every copy after it. */
let open = (): void => {}
afterEach(async () => {
  open()
  await answers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const put = (folder: string, path: string, text: string | Buffer): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
const file = (path: string, over: Partial<SessionFile> = {}): SessionFile => ({ from: join(home, path), to: join(into, path), ...over })
const TRANSCRIPT = 'chats/one.jsonl'
/** A conversation whose talk is the lines that say so. */
const session = (...others: SessionFile[]): SessionFiles =>
  ({ transcript: file(TRANSCRIPT), others, isTalk: (line) => line.startsWith('talk') })
/** Every file below [folder], with what it holds. */
const tree = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'utf8')]))
const failure = (code: string): Error => Object.assign(new Error(code), { code })

it('brings the transcript and the files beside it into folders that were not there, and says how much', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  put(home, 'results/deep/er/1.txt', 'a result')
  put(home, 'tasks/2.json', '{}')
  const copied = await copySession(session(file('results/deep/er/1.txt'), file('tasks/2.json')))
  expect(copied).toEqual({ ok: true, bytes: 7, total: 17, ms: expect.any(Number) })
  expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n', '1.txt': 'a result', '2.json': '{}' })
  expect(tree(home)).toEqual(tree(into))
})

it('brings the transcript last, once all it names is there', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  const names = Array.from({ length: 9 }, (_, i) => `results/${i}.txt`)
  for (const name of names) put(home, name, name)
  let beside: Record<string, string> = {}
  parts.first = (name) => { if (name === 'one.jsonl') beside = tree(into) }
  expect(await copySession(session(...names.map((name) => file(name))))).toMatchObject({ ok: true })
  expect(beside).toEqual(Object.fromEntries(names.map((name) => [basename(name), name])))
})

// Codex's own earlier rollouts: with one of them there and not the newest, it would go on in that one.
it('what the transcript begins in comes after it, one at a time in the order it is given', async () => {
  for (const path of [TRANSCRIPT, 'newest', 'older', 'oldest', 'results/1.txt']) put(home, path, `talk ${path}\n`)
  const all = session(...['newest', 'older', 'oldest'].map((path) => file(path, { upTo: 5, after: true })), file('results/1.txt'))
  const there: string[][] = []
  parts.first = () => { there.push(Object.keys(tree(into)).sort()) }
  expect(await copySession(all)).toMatchObject({ ok: true })
  expect(parts.begun).toEqual(['1.txt', 'one.jsonl', 'newest', 'older', 'oldest'])
  const before = (n: number): string[] => parts.begun.slice(0, n).sort()
  expect(there).toEqual([0, 1, 2, 3, 4].map(before))
})

describe('a copy that is there already', () => {
  const ours = 'talk 1\nmode a\ntalk 2\n'

  it.each([
    ['nothing yet', ''],
    ['the beginning', 'talk 1\nmode a\n'],
    ['the beginning, its last line not whole yet', 'talk 1\nmode a\ntal'],
    ['the beginning, and what the engine added as it ended', 'talk 1\nmode b\nsession-owner\n'],
    ['the same talk, and longer', `${ours}mode b\n${'session-owner\n'.repeat(50)}`],
    ['the same talk, its last line with no break', ours.trimEnd()],
  ])('is replaced when it is %s', async (_, there) => {
    put(home, TRANSCRIPT, ours)
    put(into, TRANSCRIPT, there)
    expect(await copySession(session())).toMatchObject({ ok: true, bytes: ours.length })
    expect(tree(into)).toEqual({ 'one.jsonl': ours })
  })

  it.each([
    ['a turn of its own', ours, 'talk 1\nmode a\ntalk other\n'],
    ['a turn after what the engine added', ours, 'talk 1\nmode b\nmode c\ntalk other\n'],
    ['a turn after all of ours', ours, `${ours}talk 3\n`],
    ['a turn that is not whole yet', ours, `${ours}talk`],
    ['another conversation', ours, 'talk 9\n'],
    ['a turn, and ours is empty', '', 'talk 1\n'],
    ['a line too long to tell', ours, `${ours}mode ${'x'.repeat(MiB)}\n`],
  ])('stops the copy when it has %s, and every file there is as it was', async (_, text, there) => {
    put(home, TRANSCRIPT, text)
    put(home, 'results/1.txt', 'ours')
    put(home, 'results/2.txt', 'new')
    put(into, TRANSCRIPT, there)
    put(into, 'results/1.txt', 'theirs')
    const before = tree(into)
    expect(await copySession(session(file('results/1.txt'), file('results/2.txt')))).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual(before)
    expect(parts.begun).toEqual([])
  })

  it('is not written again when it is the same, and its size is the answer', async () => {
    put(home, TRANSCRIPT, ours)
    put(into, TRANSCRIPT, ours)
    expect(await copySession(session())).toMatchObject({ ok: true, bytes: ours.length, total: 0 })
    expect(parts.begun).toEqual([])
  })

  // The old engine still writes in it: what came as it was copied would be lost with the file.
  // A Mac's disk and Windows' take one letter case for the other.
  it.each(existsSync(tmpdir().toUpperCase()) ? ['a', 'A'] : ['a'])('is not written over itself, as where both accounts keep their conversations in one folder: %s', async (name) => {
    put(home, TRANSCRIPT, ours)
    put(home, 'chats/one/1.txt', 'a result')
    const here = (path: string): SessionFile => ({ from: join(home, path), to: join(root, name, path) })
    let looks = 0
    parts.looking = (path) => { if (path.endsWith('.jsonl') && ++looks === 3) appendFileSync(path, 'talk 3\n') }
    expect(await copySession({ ...session(here('chats/one/1.txt')), transcript: here(TRANSCRIPT) })).toMatchObject({ ok: true, bytes: ours.length, total: 0 })
    expect([looks, parts.begun]).toEqual([3, []])
  })
})

describe('a file beside the transcript', () => {
  beforeEach(() => put(home, TRANSCRIPT, 'talk 1\n'))

  it('that is there and differs is replaced, the same one is not written again, and one only there is left', async () => {
    for (const [name, text] of [['longer', 'talk mine'], ['shorter', 'talk'], ['same', 'same'], ['as-long', 'mine']]) put(home, `results/${name}`, text)
    for (const [name, text] of [['longer', 'talk'], ['shorter', 'talk theirs'], ['same', 'same'], ['as-long', 'thei'], ['only', 'theirs']]) put(into, `results/${name}`, text)
    const all = ['longer', 'shorter', 'same', 'as-long'].map((name) => file(`results/${name}`))
    expect(await copySession(session(...all))).toMatchObject({ ok: true, total: 7 + 'talk mine'.length + 'talk'.length + 'mine'.length })
    expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n', longer: 'talk mine', shorter: 'talk', same: 'same', 'as-long': 'mine', only: 'theirs' })
    expect(parts.begun.sort()).toEqual(['as-long', 'longer', 'one.jsonl', 'shorter'])
  })

  // A fork's parent: the fork reads its first [upTo] bytes.
  describe('that is needed as far as a place', () => {
    const parent = 'talk 1\ntalk 2\ntalk 3\n'
    const upTo = 'talk 1\ntalk 2\n'.length

    it.each([
      ['went on by itself after it', 'talk 1\ntalk 2\ntalk other\n'],
      ['ends there', 'talk 1\ntalk 2\n'],
    ])('stays as it is when the one there %s', async (_, there) => {
      put(home, 'parent', parent)
      put(into, 'parent', there)
      expect(await copySession(session(file('parent', { upTo })))).toMatchObject({ ok: true })
      expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n', parent: there })
    })

    it('is replaced when the one there ends before it, and stops the copy when that went on by itself before it', async () => {
      put(home, 'parent', parent)
      put(into, 'parent', 'talk 1\nmode\n')
      expect(await copySession(session(file('parent', { upTo })))).toMatchObject({ ok: true })
      expect(tree(into).parent).toBe(parent)
      put(into, 'parent', 'talk 1\ntalk other\n')
      expect(await copySession(session(file('parent', { upTo })))).toEqual({ ok: false, why: 'other_copy' })
      expect(tree(into).parent).toBe('talk 1\ntalk other\n')
    })
  })

  // A subagent's: another conversation there can have gone on with it, as a fork and its parent know the same ones.
  describe('that may have gone on there', () => {
    const ours = 'talk 1\ntalk 2\nmode a\n'

    it.each([
      ['has all of ours, and more', `${ours}talk 3\n`],
      ['has all of ours, and more that is no talk', `${ours}mode b\n`],
      ['went on by itself', 'talk 1\ntalk other\n'],
      ['has a line too long to tell', `talk 1\nmode ${'x'.repeat(MiB)}\n`],
    ])('stays as it is when the one there %s, and the copy goes on', async (_, there) => {
      put(home, 'subagent', ours)
      put(into, 'subagent', there)
      expect(await copySession(session(file('subagent', { kept: true })))).toMatchObject({ ok: true, total: 7 })
      expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n', subagent: there })
    })

    it('is replaced when the one there is the beginning of ours', async () => {
      put(home, 'subagent', ours)
      put(into, 'subagent', 'talk 1\nmode b\nmode c\n')
      expect(await copySession(session(file('subagent', { kept: true })))).toMatchObject({ ok: true })
      expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n', subagent: ours })
    })
  })
})

// A large one takes seconds to copy, and an engine there can write meanwhile.
describe('a file that changed since it was checked', () => {
  const [ours, beginning] = ['talk 1\ntalk 2\n', 'talk 1\nmode a\n']
  const old = new Date(2026, 11, 19)
  /** [change] comes to [path] there once the half file [at] is begun. */
  const meanwhile = (change: (path: string) => void, path: string, at = basename(path)): void => {
    parts.first = (name) => { if (name === at) change(join(into, path)) }
  }
  beforeEach(() => {
    put(home, TRANSCRIPT, ours)
    put(home, 'results/1.txt', 'a result')
    put(into, TRANSCRIPT, beginning)
    utimesSync(join(into, TRANSCRIPT), old, old)
  })

  it.each<[string, string, (path: string) => void, string]>([
    ['a turn came', 'one.jsonl', (path) => appendFileSync(path, 'talk other\n'), `${beginning}talk other\n`],
    ['a turn came as the files beside it were copied', '1.txt', (path) => appendFileSync(path, 'talk other\n'), `${beginning}talk other\n`],
    // Some disks keep the time to two seconds.
    ['a turn came at the time of the last', 'one.jsonl', (path) => {
      appendFileSync(path, 'talk other\n')
      utimesSync(path, old, old)
    }, `${beginning}talk other\n`],
    ['it was written anew, as long as before', 'one.jsonl', (path) => writeFileSync(path, 'talk 1\ntalk b\n'), 'talk 1\ntalk b\n'],
    ['another took its place, as long and as old', 'one.jsonl', (path) => {
      writeFileSync(`${path}.new`, 'talk 1\ntalk c\n')
      utimesSync(`${path}.new`, old, old)
      renameSync(`${path}.new`, path)
    }, 'talk 1\ntalk c\n'],
  ])('is not replaced when it is the transcript: %s', async (_, at, change, there) => {
    meanwhile(change, TRANSCRIPT, at)
    expect(await copySession(session(file('results/1.txt')))).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ 'one.jsonl': there, '1.txt': 'a result' })
    expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session not copied \(OTHER_COPY\) · \d+ ms$/)])
  })

  it('is not replaced when it is a transcript that was not there, and the next copy judges it anew', async () => {
    rmSync(join(into, TRANSCRIPT))
    meanwhile((path) => writeFileSync(path, beginning), TRANSCRIPT)
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ 'one.jsonl': beginning })
    parts.first = () => undefined
    expect(await copySession(session())).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({ 'one.jsonl': ours })
  })

  it.skipIf(!canLinkFiles)('is not replaced when it is where a link there leads', async () => {
    renameSync(join(into, TRANSCRIPT), join(root, 'elsewhere.jsonl'))
    symlinkSync(join(root, 'elsewhere.jsonl'), join(into, TRANSCRIPT))
    meanwhile((path) => appendFileSync(path, 'talk other\n'), TRANSCRIPT)
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(readFileSync(join(into, TRANSCRIPT), 'utf8')).toBe(`${beginning}talk other\n`)
  })

  it.each<[string, Partial<SessionFile>]>([['a fork\'s parent', { upTo: 14 }], ['a subagent\'s', { kept: true }], ['one it begins in', { upTo: 14, after: true }]])(
    'is not replaced when it is %s', async (_, over) => {
      put(home, 'parent', ours)
      put(into, 'parent', 'talk 1\n')
      meanwhile((path) => appendFileSync(path, 'talk other\n'), 'parent')
      expect(await copySession(session(file('parent', over)))).toEqual({ ok: false, why: 'other_copy' })
      expect(tree(into).parent).toBe('talk 1\ntalk other\n')
    })

  it('is replaced when it is another file beside the transcript, whatever it holds', async () => {
    meanwhile((path) => writeFileSync(path, 'theirs'), 'results/1.txt')
    mkdirSync(join(into, 'results'))
    expect(await copySession(session(file('results/1.txt')))).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({ 'one.jsonl': ours, '1.txt': 'a result' })
  })

  it.each([['to nothing', TRANSCRIPT, 0], ['to a part of it', TRANSCRIPT, 7], ['to a part of it, beside the transcript', 'results/1.txt', 3]])(
    'is not copied when ours was cut %s', async (_, path, left) => {
      put(into, 'results/1.txt', 'old')
      parts.first = (name) => { if (name === basename(path)) truncateSync(join(home, path), left) }
      expect(await copySession(session(file('results/1.txt')))).toEqual({ ok: false, why: 'failed' })
      expect(tree(into)).toEqual({ 'one.jsonl': beginning, '1.txt': path === TRANSCRIPT ? 'a result' : 'old' })
    })
})

// Claude Code removes the file of a task that is done: one that came back would be done again.
describe('what is done here and still there', () => {
  const all = (): SessionFiles => ({ ...session(file('tasks/3.json')), done: ['tasks/1.json', 'tasks/2.json'].map((path) => join(into, path)) })
  const there = (): string[] => Object.keys(tree(join(into, 'tasks'))).sort()
  beforeEach(() => {
    put(home, TRANSCRIPT, 'talk 1\ntalk 2\n')
    put(into, TRANSCRIPT, 'talk 1\n')
    for (const name of ['1.json', '2.json', '3.json', '4.json']) put(into, `tasks/${name}`, 'old')
    put(home, 'tasks/3.json', 'ours')
  })

  it('is removed once the transcript is in place, and nothing else', async () => {
    const transcripts: string[] = []
    parts.removing = (path) => { if (!path.endsWith('.harness-part')) transcripts.push(readFileSync(join(into, TRANSCRIPT), 'utf8')) }
    expect(await copySession(all())).toMatchObject({ ok: true, total: 18 })
    expect(transcripts).toEqual(['talk 1\ntalk 2\n', 'talk 1\ntalk 2\n'])
    expect(tree(join(into, 'tasks'))).toEqual({ '3.json': 'ours', '4.json': 'old' })
  })

  // As the next try after a process that died before it had removed them.
  it('is removed when the same transcript is there already', async () => {
    put(into, TRANSCRIPT, 'talk 1\ntalk 2\n')
    expect(await copySession(all())).toMatchObject({ ok: true, total: 4 })
    expect(there()).toEqual(['3.json', '4.json'])
  })

  it.each([
    ['the disk is full', () => { parts.first = (name) => { if (name === 'one.jsonl') throw failure('ENOSPC') } }, 'disk'],
    ['there is another copy', () => put(into, TRANSCRIPT, 'talk other\n'), 'other_copy'],
  ])('stays when %s', async (_, make, why) => {
    make()
    expect(await copySession(all())).toEqual({ ok: false, why })
    expect(there()).toEqual(['1.json', '2.json', '3.json', '4.json'])
  })

  it('stays when both accounts keep their conversations in one folder', async () => {
    expect(await copySession({ ...all(), transcript: { from: join(home, TRANSCRIPT), to: join(home, TRANSCRIPT) } })).toMatchObject({ ok: true })
    expect(there()).toEqual(['1.json', '2.json', '3.json', '4.json'])
  })

  it('and can\'t be removed is counted, as is one whose disk does not answer, and the copy is as good', async () => {
    parts.removing = (path) => { if (path.endsWith('1.json')) throw failure('EIO') }
    expect(await copySession(all())).toMatchObject({ ok: true })
    expect(there()).toEqual(['1.json', '3.json', '4.json'])
    expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 2 files · 0\.0 MB · \d+ ms · 1 not removed$/)])

    Object.assign(silentDisk, { path: join(into, 'tasks', '1.json'), asks: ['unlink'] })
    parts.removing = () => {}
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const copying = copySession(all())
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await copying).toMatchObject({ ok: true })
    expect(logged.at(-1)).toMatch(/ · 1 not removed$/)
  })

  it('and is gone by then is no failure', async () => {
    rmSync(join(into, 'tasks/1.json'))
    expect(await copySession(all())).toMatchObject({ ok: true })
    expect(logged).toEqual([expect.stringMatching(/ ms$/)])
  })
})

describe('a copy that fails', () => {
  const names = Array.from({ length: 12 }, (_, i) => `results/${i}.txt`)
  const others = (): SessionFile[] => names.map((name) => file(name))
  beforeEach(() => {
    put(home, TRANSCRIPT, 'talk 1\ntalk 2\n')
    put(into, TRANSCRIPT, 'talk 1\nmode\n')
    for (const name of names) {
      put(home, name, `new ${name}`)
      put(into, name, `old ${name}`)
    }
  })

  it.each([['ENOSPC', 'disk'], ['EDQUOT', 'disk'], ['EACCES', 'failed']])('in the middle (%s) says %s: the old transcript stays, and each file beside it is whole', async (code, why) => {
    parts.first = (name) => { if (name === '5.txt') throw failure(code) }
    expect(await copySession(session(...others()))).toEqual({ ok: false, why })
    const there = tree(into)
    expect(there['one.jsonl']).toBe('talk 1\nmode\n')
    expect(Object.keys(there).sort()).toEqual(['one.jsonl', ...names.map((name) => basename(name))].sort())
    for (const name of names) expect([`old ${name}`, `new ${name}`]).toContain(there[basename(name)])
    expect(logged).toEqual([expect.stringMatching(new RegExp(`^\\[accounts\\] session not copied \\(${code}\\) · \\d+ ms$`))])
    // The next one carries on from what is there.
    parts.first = () => undefined
    expect(await copySession(session(...others()))).toMatchObject({ ok: true })
    expect(tree(into)).toEqual(tree(home))
  })

  it('at the transcript leaves the one there as it was', async () => {
    parts.first = (name) => { if (name === 'one.jsonl') throw failure('ENOSPC') }
    expect(await copySession(session(...others()))).toEqual({ ok: false, why: 'disk' })
    expect(tree(into)).toEqual({ ...tree(home), 'one.jsonl': 'talk 1\nmode\n' })
  })

  // The next try would write the same half files.
  it('starts no more, and answers once those under way have ended', async () => {
    let ended = false
    const until = new Promise<void>((resolve) => { open = resolve })
    parts.first = () => { if (parts.begun.length === 1) throw failure('ENOSPC'); return until }
    const copying = copySession(session(...others())).finally(() => { ended = true })
    // The first fails, two are held, and the fourth waits for one of them (answered.ts).
    await vi.waitFor(() => expect(parts.begun).toHaveLength(3))
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(ended).toBe(false)
    open()
    expect(await copying).toEqual({ ok: false, why: 'disk' })
    expect(parts.begun.sort()).toEqual(['0.txt', '1.txt', '2.txt', '3.txt'])
  })

  it.each([
    ['a file beside it is gone', () => rmSync(join(home, names[11]))],
    ['the transcript is gone', () => rmSync(join(home, TRANSCRIPT))],
    ['the transcript is a folder', () => { rmSync(join(home, TRANSCRIPT)); mkdirSync(join(home, TRANSCRIPT)) }],
    ['a folder has the name of one there', () => { rmSync(join(into, names[11])); mkdirSync(join(into, names[11])) }],
    ['a folder has the transcript\'s name there', () => { rmSync(join(into, TRANSCRIPT)); mkdirSync(join(into, TRANSCRIPT)) }],
  ])('as %s writes nothing', async (_, change) => {
    change()
    const before = tree(into)
    expect(await copySession(session(...others()))).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual(before)
    expect(parts.begun).toEqual([])
  })

  it.skipIf(!canLinkFiles).each(['chats/one.jsonl', 'results/11.txt'])('as %s is a link writes nothing: what that leads to can be a login', async (path) => {
    put(root, 'login.json', 'made-up')
    rmSync(join(home, path))
    symlinkSync(join(root, 'login.json'), join(home, path))
    const before = tree(into)
    expect(await copySession(session(...others()))).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual(before)
  })
})

it.skipIf(!canLinkFiles)('writes over a link there, and not through it', async () => {
  put(home, TRANSCRIPT, 'talk 1\ntalk 2\n')
  put(home, 'results/1.txt', 'ours')
  put(root, 'elsewhere.jsonl', 'talk 1\n')
  put(root, 'elsewhere.txt', 'theirs')
  for (const folder of ['chats', 'results']) mkdirSync(join(into, folder))
  symlinkSync(join(root, 'elsewhere.jsonl'), join(into, TRANSCRIPT))
  symlinkSync(join(root, 'elsewhere.txt'), join(into, 'results/1.txt'))
  expect(await copySession(session(file('results/1.txt')))).toMatchObject({ ok: true })
  expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\ntalk 2\n', '1.txt': 'ours' })
  expect([readFileSync(join(root, 'elsewhere.jsonl'), 'utf8'), readFileSync(join(root, 'elsewhere.txt'), 'utf8')]).toEqual(['talk 1\n', 'theirs'])
})

// The old engine runs until the restart, which compares this size with the file's.
it('answers the size it copied when the transcript grows meanwhile', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  put(home, 'results/1.txt', 'a result')
  parts.first = (name) => { appendFileSync(join(home, TRANSCRIPT), name === 'one.jsonl' ? 'talk 3\n' : 'talk 2\n') }
  expect(await copySession(session(file('results/1.txt')))).toMatchObject({ ok: true, bytes: 14, total: 22 })
  expect(readFileSync(join(into, TRANSCRIPT), 'utf8')).toBe('talk 1\ntalk 2\n')
  expect(statSync(join(home, TRANSCRIPT)).size).toBe(21)
})

it('many small files go four at once, and a large one alone', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  const names = Array.from({ length: 200 }, (_, i) => `results/${i}.txt`)
  for (const name of names) put(home, name, name)
  put(home, 'results/large', Buffer.alloc(3 * MiB, 'x'))
  let [most, beside] = [0, 0]
  const halves = (): number => readdirSync(join(into, 'results')).filter((name) => name.endsWith('.harness-part')).length
  parts.first = (name) => {
    // This one is not there yet.
    if (name === 'large') beside = halves()
    else if (name !== 'one.jsonl') most = Math.max(most, halves() + 1)
  }
  expect(await copySession(session(...names.slice(0, 100).map((name) => file(name)), file('results/large'), ...names.slice(100).map((name) => file(name)))))
    .toMatchObject({ ok: true })
  expect(readdirSync(join(into, 'results'))).toHaveLength(201)
  expect(most).toBeLessThanOrEqual(4)
  expect(beside).toBe(0)
})

it('the log has a count, a size and a time, and no name or folder', async () => {
  put(home, TRANSCRIPT, Buffer.alloc(2 * MiB, 'talk '))
  put(home, 'results/1.txt', 'a result')
  put(home, 'results/2.txt', 'the same')
  put(into, 'results/2.txt', 'the same')
  await copySession(session(file('results/1.txt'), file('results/2.txt')))
  expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 2 files · 2\.0 MB · \d+ ms$/)])
})

describe('a disk that does not answer', () => {
  const late = async (): Promise<void> => {
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
  }
  beforeEach(() => {
    put(home, TRANSCRIPT, 'talk 1\n')
    for (const name of ['1.txt', '2.txt', '3.txt']) put(home, `results/${name}`, name)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  const all = (): SessionFiles => session(...['1.txt', '2.txt', '3.txt'].map((name) => file(`results/${name}`)))

  it.each([['a file beside the transcript', () => join(home, 'results')], ['the transcript', () => join(home, 'chats')], ['the other account\'s folder', () => into]])(
    'ends the copy as failed at %s, with one question under way and nothing written', async (_, silent) => {
      silentDisk.path = silent()
      const copying = copySession(all())
      await late()
      expect(await copying).toEqual({ ok: false, why: 'failed' })
      expect([silentDisk.asked.length, parts.begun]).toEqual([1, []])
      expect(logged).toEqual([expect.stringContaining('disk given up on'), expect.stringMatching(/^\[accounts\] session not copied \(ETIMEDOUT\) · \d+ ms$/)])
    })

  it('holds no other copy', async () => {
    const [from, to] = [join(root, 'other.jsonl'), join(root, 'there', 'other.jsonl')]
    put(root, 'other.jsonl', 'talk 5\n')
    silentDisk.path = join(home, 'results')
    const copying = copySession(all())
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    expect(await copySession({ ...session(), transcript: { from, to } })).toMatchObject({ ok: true })
    await late()
    await copying
  })

  // Windows lets only some accounts link to a share.
  it.skipIf(process.platform === 'win32')('is asked once, by whatever link there leads to it', async () => {
    silentDisk.path = VOLUME
    mkdirSync(join(into, 'chats'))
    put(home, 'chats/two.jsonl', 'talk 1\n')
    for (const name of ['one.jsonl', 'two.jsonl']) symlinkSync(join(VOLUME, name), join(into, 'chats', name))
    const copying = copySession(session())
    await late()
    expect(await copying).toEqual({ ok: false, why: 'failed' })
    expect(await copySession({ ...session(), transcript: file('chats/two.jsonl') })).toEqual({ ok: false, why: 'failed' })
    expect(silentDisk.asked).toHaveLength(1)
  })

  it('is not waited for to remove half files', async () => {
    silentDisk.path = join(into, 'results')
    const dropping = dropParts(all()).catch((error) => error)
    await late()
    expect(await dropping).toMatchObject({ code: 'ETIMEDOUT' })
    expect(silentDisk.asked).toHaveLength(1)
  })
})

it('what a process that died left half written is removed, and nothing else', async () => {
  const all = session(file('results/1.txt'), file('results/2.txt'), file('not-there/3.txt'))
  put(into, TRANSCRIPT, 'whole')
  put(into, 'results/1.txt', 'whole too')
  for (const path of [TRANSCRIPT, 'results/1.txt', 'results/2.txt', 'results/of-another.txt']) put(into, `${path}.harness-part`, 'half')
  await dropParts(all)
  expect(tree(into)).toEqual({ 'one.jsonl': 'whole', '1.txt': 'whole too', 'of-another.txt.harness-part': 'half' })
  expect(existsSync(join(into, 'not-there'))).toBe(false)
})
