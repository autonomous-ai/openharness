import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
const file = (path: string): SessionFile => ({ from: join(home, path), to: join(into, path) })
const TRANSCRIPT = 'chats/one.jsonl'
/** A conversation whose talk is the lines that say so. */
const session = (transcript = file(TRANSCRIPT)): SessionFiles => ({ transcript, isTalk: (line) => line.startsWith('talk') })
/** Every file below [folder], with what it holds. */
const tree = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'utf8')]))
const failure = (code: string): Error => Object.assign(new Error(code), { code })

it('brings the transcript into a folder that was not there, and says how much', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  expect(await copySession(session())).toEqual({ ok: true, bytes: 7, total: 7, ms: expect.any(Number) })
  expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\n' })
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
  ])('stops the copy when it has %s, and the one there is as it was', async (_, text, there) => {
    put(home, TRANSCRIPT, text)
    put(into, TRANSCRIPT, there)
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ 'one.jsonl': there })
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
  it.each(existsSync(tmpdir().toUpperCase()) ? ['a', 'A'] : ['a'])('is not written over itself, as every account\'s conversations are one folder: %s', async (name) => {
    put(home, TRANSCRIPT, ours)
    let looks = 0
    parts.looking = (path) => { if (path.endsWith('.jsonl') && ++looks === 3) appendFileSync(path, 'talk 3\n') }
    expect(await copySession(session({ from: join(home, TRANSCRIPT), to: join(root, name, TRANSCRIPT) }))).toMatchObject({ ok: true, bytes: ours.length, total: 0 })
    expect([looks, parts.begun]).toEqual([3, []])
  })
})

// A large one takes seconds to copy, and an engine there can write meanwhile.
describe('a transcript that changed since it was checked', () => {
  const [ours, beginning] = ['talk 1\ntalk 2\n', 'talk 1\nmode a\n']
  const old = new Date(2026, 11, 19)
  /** [change] comes to the transcript there once its half file is begun. */
  const meanwhile = (change: (path: string) => void): void => {
    parts.first = (name) => { if (name === 'one.jsonl') change(join(into, TRANSCRIPT)) }
  }
  beforeEach(() => {
    put(home, TRANSCRIPT, ours)
    put(into, TRANSCRIPT, beginning)
    utimesSync(join(into, TRANSCRIPT), old, old)
  })

  it.each<[string, (path: string) => void, string]>([
    ['a turn came', (path) => appendFileSync(path, 'talk other\n'), `${beginning}talk other\n`],
    // Some disks keep the time to two seconds.
    ['a turn came at the time of the last', (path) => {
      appendFileSync(path, 'talk other\n')
      utimesSync(path, old, old)
    }, `${beginning}talk other\n`],
    ['it was written anew, as long as before', (path) => writeFileSync(path, 'talk 1\ntalk b\n'), 'talk 1\ntalk b\n'],
    ['another took its place, as long and as old', (path) => {
      writeFileSync(`${path}.new`, 'talk 1\ntalk c\n')
      utimesSync(`${path}.new`, old, old)
      renameSync(`${path}.new`, path)
    }, 'talk 1\ntalk c\n'],
  ])('is not replaced: %s', async (_, change, there) => {
    meanwhile(change)
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ 'one.jsonl': there })
    expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session not copied \(OTHER_COPY\) · \d+ ms$/)])
  })

  it('is not replaced when it was not there, and the next copy judges it anew', async () => {
    rmSync(join(into, TRANSCRIPT))
    meanwhile((path) => writeFileSync(path, beginning))
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(tree(into)).toEqual({ 'one.jsonl': beginning })
    parts.first = () => undefined
    expect(await copySession(session())).toMatchObject({ ok: true })
    expect(tree(into)).toEqual({ 'one.jsonl': ours })
  })

  it.skipIf(!canLinkFiles)('is not replaced when it is where a link there leads', async () => {
    renameSync(join(into, TRANSCRIPT), join(root, 'elsewhere.jsonl'))
    symlinkSync(join(root, 'elsewhere.jsonl'), join(into, TRANSCRIPT))
    meanwhile((path) => appendFileSync(path, 'talk other\n'))
    expect(await copySession(session())).toEqual({ ok: false, why: 'other_copy' })
    expect(readFileSync(join(into, TRANSCRIPT), 'utf8')).toBe(`${beginning}talk other\n`)
  })

  it.each([['to nothing', 0], ['to a part of it', 7]])('is not copied when ours was cut %s', async (_, left) => {
    parts.first = () => { truncateSync(join(home, TRANSCRIPT), left) }
    expect(await copySession(session())).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual({ 'one.jsonl': beginning })
  })
})

describe('a copy that fails', () => {
  beforeEach(() => {
    put(home, TRANSCRIPT, 'talk 1\ntalk 2\n')
    put(into, TRANSCRIPT, 'talk 1\nmode\n')
  })

  it.each([['ENOSPC', 'disk'], ['EDQUOT', 'disk'], ['EACCES', 'failed']])('(%s) says %s and leaves the one there as it was; the next carries on', async (code, why) => {
    parts.first = () => { throw failure(code) }
    expect(await copySession(session())).toEqual({ ok: false, why })
    expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\nmode\n' })
    expect(logged).toEqual([expect.stringMatching(new RegExp(`^\\[accounts\\] session not copied \\(${code}\\) · \\d+ ms$`))])
    parts.first = () => undefined
    expect(await copySession(session())).toMatchObject({ ok: true })
    expect(tree(into)).toEqual(tree(home))
  })

  it.each([
    ['the transcript is gone', () => rmSync(join(home, TRANSCRIPT))],
    ['the transcript is a folder', () => { rmSync(join(home, TRANSCRIPT)); mkdirSync(join(home, TRANSCRIPT)) }],
    ['a folder has the transcript\'s name there', () => { rmSync(join(into, TRANSCRIPT)); mkdirSync(join(into, TRANSCRIPT)) }],
  ])('as %s writes nothing', async (_, change) => {
    change()
    const before = tree(into)
    expect(await copySession(session())).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual(before)
    expect(parts.begun).toEqual([])
  })

  it.skipIf(!canLinkFiles)('as the transcript is a link writes nothing: what that leads to can be a login', async () => {
    put(root, 'login.json', 'made-up')
    rmSync(join(home, TRANSCRIPT))
    symlinkSync(join(root, 'login.json'), join(home, TRANSCRIPT))
    const before = tree(into)
    expect(await copySession(session())).toEqual({ ok: false, why: 'failed' })
    expect(tree(into)).toEqual(before)
  })
})

it.skipIf(!canLinkFiles)('writes over a link there, and not through it', async () => {
  put(home, TRANSCRIPT, 'talk 1\ntalk 2\n')
  put(root, 'elsewhere.jsonl', 'talk 1\n')
  mkdirSync(join(into, 'chats'))
  symlinkSync(join(root, 'elsewhere.jsonl'), join(into, TRANSCRIPT))
  expect(await copySession(session())).toMatchObject({ ok: true })
  expect(tree(into)).toEqual({ 'one.jsonl': 'talk 1\ntalk 2\n' })
  expect(readFileSync(join(root, 'elsewhere.jsonl'), 'utf8')).toBe('talk 1\n')
})

// The old engine runs until the restart, which compares this size with the file's.
it('answers the size it copied when the transcript grows meanwhile', async () => {
  put(home, TRANSCRIPT, 'talk 1\n')
  parts.first = () => { appendFileSync(join(home, TRANSCRIPT), 'talk 2\n') }
  const copied = await copySession(session())
  expect(copied).toMatchObject({ ok: true })
  expect([copied.ok && copied.bytes, statSync(join(into, TRANSCRIPT)).size, statSync(join(home, TRANSCRIPT)).size]).toEqual([7, 7, 14])
})

it('the log has a count, a size and a time, and no name or folder', async () => {
  put(home, TRANSCRIPT, Buffer.alloc(2 * MiB, 'talk '))
  await copySession(session())
  expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 1 files · 2\.0 MB · \d+ ms$/)])
})

describe('a disk that does not answer', () => {
  const late = async (): Promise<void> => {
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
  }
  beforeEach(() => {
    put(home, TRANSCRIPT, 'talk 1\n')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it.each([['the transcript', () => join(home, 'chats')], ['the other account\'s folder', () => into]])(
    'ends the copy as failed at %s, with one question under way and nothing written', async (_, silent) => {
      silentDisk.path = silent()
      const copying = copySession(session())
      await late()
      expect(await copying).toEqual({ ok: false, why: 'failed' })
      expect([silentDisk.asked.length, parts.begun]).toEqual([1, []])
      expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session not copied \(ETIMEDOUT\) · \d+ ms$/)])
    })

  it('holds no other copy', async () => {
    const [from, to] = [join(root, 'other.jsonl'), join(root, 'there', 'other.jsonl')]
    put(root, 'other.jsonl', 'talk 5\n')
    silentDisk.path = join(home, 'chats')
    const copying = copySession(session())
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    expect(await copySession(session({ from, to }))).toMatchObject({ ok: true })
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
    expect(await copySession(session(file('chats/two.jsonl')))).toEqual({ ok: false, why: 'failed' })
    expect(silentDisk.asked).toHaveLength(1)
  })

  it('is not waited for to remove a half file', async () => {
    silentDisk.path = join(into, 'chats')
    const dropping = dropParts(session()).catch((error) => error)
    await late()
    expect(await dropping).toMatchObject({ code: 'ETIMEDOUT' })
    expect(silentDisk.asked).toHaveLength(1)
  })
})

it('what a process that died left half written is removed, and nothing else', async () => {
  put(into, TRANSCRIPT, 'whole')
  for (const path of [TRANSCRIPT, 'chats/of-another.jsonl']) put(into, `${path}.harness-part`, 'half')
  await dropParts(session())
  expect(tree(into)).toEqual({ 'one.jsonl': 'whole', 'of-another.jsonl.harness-part': 'half' })
})
