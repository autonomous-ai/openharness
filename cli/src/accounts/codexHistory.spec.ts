import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isCodexShared, onAnotherComputer, shareCodexHistory, switchable } from './codexHistory.js'
import { KEPT } from './folderRemoval.js'
import { holdWriterLocks, lockedFiles } from './writerLocks.js'

/** The moves that cross a disk, by the end of their source: their rename fails as the system's does then. */
const crossing = vi.hoisted(() => ({ from: '' }))
/** What happens as a file read for a move closes: a Codex outside Harness writing it meanwhile. */
const closing = vi.hoisted(() => ({ hook: undefined as ((path: string) => void) | undefined }))
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      const close = handle.close.bind(handle)
      handle.close = async () => { await close(); closing.hook?.(String(args[0])) }
      return handle
    },
    rename: (from: string, to: string) => crossing.from && String(from).includes(crossing.from)
      ? Promise.reject(Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })) : actual.rename(from, to),
    link: (from: string, to: string) => crossing.from && String(from).includes(crossing.from)
      ? Promise.reject(Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })) : actual.link(from, to),
  }
})

let root = '', source = '', home = ''
let logged: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-codex-history-')))
  source = join(root, 'person', '.codex')
  home = join(root, 'accounts', '1')
  for (const folder of [source, home]) mkdirSync(folder, { recursive: true })
  crossing.from = ''
  closing.hook = undefined
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const THREAD = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d'
const DAY = 'sessions/2026/12/20'
const ROLLOUT = `${DAY}/rollout-2026-12-20T10-00-00-${THREAD}.jsonl`
const free = { inUse: async () => false }
const share = (deps: Parameters<typeof shareCodexHistory>[1] = free) => shareCodexHistory({ home, source }, deps)
const put = (path: string, text: string | Buffer, folder = home): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
const read = (path: string, folder = source): string => readFileSync(join(folder, path), 'utf8')
const isLinked = (name: string): boolean => lstatSync(join(home, name)).isSymbolicLink() && realpathSync(join(home, name)) === join(source, name)
const lines = (...each: string[]): string => each.map((line) => `{"line":"${line}"}\n`).join('')
const files = (folder: string): string[] => readdirSync(folder, { recursive: true, encoding: 'utf8' })
  .filter((path) => lstatSync(join(folder, path)).isFile()).map((path) => path.split(sep).join('/')).sort()

describe('a home with no conversations of its own', () => {
  it('has its conversations and their writer locks linked to System default\'s, which gets those folders, its own alone', async () => {
    expect(await share({})).toEqual({ linked: 3, moved: 0, same: 0, kept: 0, left: 0 })
    expect([isLinked('sessions'), isLinked('archived_sessions'), isLinked('thread-writer-locks')]).toEqual([true, true, true])
    // Windows keeps no such mode: a folder there is the person's by its access list.
    if (process.platform !== 'win32') for (const name of ['sessions', 'archived_sessions', 'thread-writer-locks']) expect(statSync(join(source, name)).mode & 0o777).toBe(0o700)
    expect(await isCodexShared(home)).toBe(true)
    // Nothing more to do at the next call.
    expect(await share({})).toEqual({ linked: 0, moved: 0, same: 0, kept: 0, left: 0 })
  })

  it('what Codex writes there next is System default\'s, and an older Harness\'s path to it leads to the same file', async () => {
    await share({})
    put(ROLLOUT, lines('a'))
    expect(read(ROLLOUT)).toBe(lines('a'))
  })
})

describe('an earlier release\'s home', () => {
  it('moves each rollout to the same place in System default\'s, and the folders become links; System default\'s own stay', async () => {
    put(ROLLOUT, lines('a', 'b'))
    put('archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl', lines('old'))
    put('sessions/2026/12/19/rollout-2026-12-19T10-00-00-019b0000-0000-7000-8000-000000000002.jsonl', lines('theirs'), source)
    expect(await share()).toEqual({ linked: 3, moved: 2, same: 0, kept: 0, left: 0 })
    expect(read(ROLLOUT)).toBe(lines('a', 'b'))
    expect(files(source)).toEqual([
      'archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl',
      'sessions/2026/12/19/rollout-2026-12-19T10-00-00-019b0000-0000-7000-8000-000000000002.jsonl', ROLLOUT,
    ])
    expect([isLinked('sessions'), isLinked('archived_sessions')]).toEqual([true, true])
    // An agent on this home resumes by the path it kept: through the link, the same file.
    expect(read(ROLLOUT, home)).toBe(lines('a', 'b'))
    expect(readdirSync(home).sort()).toEqual(['archived_sessions', 'sessions', 'thread-writer-locks'])
  })

  it('a conversation both have the same, or the account\'s the start of System default\'s: System default\'s stays', async () => {
    const shorter = `${DAY}/rollout-2026-12-20T11-00-00-019b0000-0000-7000-8000-000000000003.jsonl`
    put(ROLLOUT, lines('a'))
    put(ROLLOUT, lines('a'), source)
    put(shorter, lines('a'))
    put(shorter, lines('a', 'b'), source)
    expect(await share()).toEqual({ linked: 3, moved: 0, same: 2, kept: 0, left: 0 })
    expect([read(ROLLOUT), read(shorter)]).toEqual([lines('a'), lines('a', 'b')])
  })

  // On Linux no writer lock is held: a Codex started outside Harness can add a line between the look and the removal.
  it.each([['the same', lines('a')], ['the start of System default\'s', lines('a')]])('one %s that grows as it is compared stays for the next call, whole', async (_, ours) => {
    put(ROLLOUT, ours)
    put(ROLLOUT, _ === 'the same' ? lines('a') : lines('a', 'b'), source)
    const theirs = read(ROLLOUT)
    let added = false
    closing.hook = (path) => {
      if (added || path !== join(home, ROLLOUT)) return
      added = true
      appendFileSync(path, lines('late'))
    }
    expect(await share()).toMatchObject({ moved: 0, same: 0 })
    expect([read(ROLLOUT, home), read(ROLLOUT)]).toEqual([ours + lines('late'), theirs])
  })

  // A conversation a switch copied, and that went on in the account.
  it('one where System default\'s is the start of the account\'s: the account\'s, longer, takes its place', async () => {
    put(ROLLOUT, lines('a', 'b', 'c'))
    put(ROLLOUT, lines('a'), source)
    expect(await share()).toEqual({ linked: 3, moved: 1, same: 0, kept: 0, left: 0 })
    expect(read(ROLLOUT)).toBe(lines('a', 'b', 'c'))
  })

  it('a compressed one and a plain one are compared by their text, and Codex reads the longer', async () => {
    const plain = `${DAY}/rollout-2026-12-20T12-00-00-019b0000-0000-7000-8000-000000000004.jsonl`
    put(ROLLOUT, lines('a', 'b'))
    put(`${ROLLOUT}.zst`, zstdCompressSync(lines('a')), source)
    put(`${plain}.zst`, zstdCompressSync(lines('a', 'b', 'c')))
    put(plain, lines('a'), source)
    expect(await share()).toEqual({ linked: 3, moved: 2, same: 0, kept: 0, left: 0 })
    // The plain one is the one Codex reads of two; the compressed one there is left as it was.
    expect([read(ROLLOUT), read(plain)]).toEqual([lines('a', 'b'), lines('a', 'b', 'c')])
    expect(existsSync(join(source, `${ROLLOUT}.zst`))).toBe(true)
  })

  it('two that differ past their start: System default\'s stays, and the account\'s is kept out of Codex\'s sight, counted', async () => {
    put(ROLLOUT, lines('a', 'mine'))
    put(ROLLOUT, lines('a', 'theirs'), source)
    expect(await share()).toEqual({ linked: 3, moved: 0, same: 0, kept: 1, left: 0 })
    expect([read(ROLLOUT), read(ROLLOUT, join(home, KEPT))]).toEqual([lines('a', 'theirs'), lines('a', 'mine')])
    expect(logged.join('\n')).toMatch(/codex history · linked 3 · moved 0 · same 0 · kept 1$/m)
  })

  it('a kept one is never put through a link in the way', async () => {
    put(ROLLOUT, lines('a', 'mine'))
    put(ROLLOUT, lines('a', 'theirs'), source)
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(home, KEPT), 'junction')
    expect(await share()).toEqual({ linked: 1, moved: 0, same: 0, kept: 0, left: 3 })
    expect([readdirSync(join(root, 'elsewhere')), read(ROLLOUT, home)]).toEqual([[], lines('a', 'mine')])
  })

  it('moves across disks: a copy in System default\'s first, then the account\'s goes', async () => {
    put(ROLLOUT, lines('a', 'b'))
    crossing.from = join(home, 'sessions', '2026')
    expect(await share()).toEqual({ linked: 3, moved: 1, same: 0, kept: 0, left: 0 })
    expect(read(ROLLOUT)).toBe(lines('a', 'b'))
    expect(files(source)).toEqual([ROLLOUT])
  })

  // Made again in another folder, a link that says its target from where it stands would lead elsewhere.
  it('a link of the account\'s stays where it is, counted, and keeps its folder the account\'s; what it leads to is untouched', async () => {
    put('elsewhere/notes.txt', 'theirs', root)
    put(ROLLOUT, lines('a'))
    symlinkSync('../../../../elsewhere', join(home, DAY, 'notes'))
    expect(await share()).toEqual({ linked: 1, moved: 1, same: 0, kept: 0, left: 3 })
    expect([lstatSync(join(home, DAY, 'notes')).isSymbolicLink(), existsSync(join(source, DAY, 'notes')), isLinked('sessions')]).toEqual([true, false, false])
    expect(read('elsewhere/notes.txt', root)).toBe('theirs')
    expect(logged.join('\n')).toMatch(/a link/)
  })

  describe('waits, with nothing moved', () => {
    // The archive it has none of is linked all the same: nothing moves for that.
    it('while an agent\'s row uses the home, or that can\'t be told', async () => {
      put(ROLLOUT, lines('a'))
      expect(await share({ inUse: async () => true })).toEqual({ linked: 1, moved: 0, same: 0, kept: 0, left: 2 })
      expect(await share({})).toEqual({ linked: 0, moved: 0, same: 0, kept: 0, left: 2 })
      expect([files(source), isLinked('sessions'), await isCodexShared(home)]).toEqual([[], false, false])
      expect(logged.join('\n')).toMatch(/left 2 · in use · waits$/m)
      expect(logged.join('\n')).toMatch(/left 2 · not known in use · waits$/m)
    })

    // Codex holds a thread's lock while it writes its rollout (writerLocks.ts). Linux has no locked open: /proc/locks says.
    it.skipIf(process.platform === 'linux')('while a Codex holds a writer lock of the home; and goes on once it is let go', async () => {
      put(ROLLOUT, lines('a'))
      put(`thread-writer-locks/${THREAD}.lock`, '')
      const codex = await holdAsCodex(join(home, 'thread-writer-locks', `${THREAD}.lock`))
      try {
        expect(await share()).toEqual({ linked: 1, moved: 0, same: 0, kept: 0, left: 2 })
        expect(files(source)).toEqual([])
      } finally { await codex.close() }
      // The lock moves too, the writer locks being every account's now.
      expect(await share()).toEqual({ linked: 2, moved: 2, same: 0, kept: 0, left: 0 })
      expect(isLinked('thread-writer-locks')).toBe(true)
    })

    it.skipIf(process.platform === 'linux')('a longer one while System default\'s own Codex writes the shorter: that one alone', async () => {
      const other = `${DAY}/rollout-2026-12-20T13-00-00-019b0000-0000-7000-8000-000000000005.jsonl`
      put(ROLLOUT, lines('a', 'b'))
      put(ROLLOUT, lines('a'), source)
      put(other, lines('x'))
      put(`thread-writer-locks/${THREAD}.lock`, '', source)
      const codex = await holdAsCodex(join(source, 'thread-writer-locks', `${THREAD}.lock`))
      try {
        expect(await share()).toEqual({ linked: 1, moved: 1, same: 0, kept: 0, left: 3 })
        expect([read(ROLLOUT), isLinked('sessions')]).toEqual([lines('a'), false])
      } finally { await codex.close() }
      expect(await share()).toEqual({ linked: 2, moved: 1, same: 0, kept: 0, left: 0 })
      expect(read(ROLLOUT)).toBe(lines('a', 'b'))
    })
  })

  describe('writer locks', () => {
    const LOCK = `thread-writer-locks/${THREAD}.lock`
    // Its conversations are System default's already: the locks move in the same window as they would, never outside it.
    it.skipIf(process.platform === 'linux')('one a Codex holds is never taken; once let go, a namesake of System default\'s keeps the account\'s out of sight, never gone', async () => {
      put(LOCK, '')
      put(LOCK, '', source)
      const codex = await holdAsCodex(join(home, LOCK))
      try {
        expect(await share()).toEqual({ linked: 2, moved: 0, same: 0, kept: 0, left: 1 })
        expect([lstatSync(join(home, 'thread-writer-locks')).isDirectory(), existsSync(join(home, LOCK))]).toEqual([true, true])
        expect(logged.join('\n')).toMatch(/left 1 · written there$/m)
      } finally { await codex.close() }
      expect(await share()).toEqual({ linked: 1, moved: 0, same: 0, kept: 1, left: 0 })
      expect([isLinked('thread-writer-locks'), files(join(home, KEPT)), files(source)]).toEqual([true, [LOCK], [LOCK]])
    })

    it('move only while no agent uses the home', async () => {
      put(LOCK, '')
      put('thread-writer-locks/.coordination.lock', '')
      expect(await share({ inUse: async () => true })).toEqual({ linked: 2, moved: 0, same: 0, kept: 0, left: 1 })
      expect(files(home)).toEqual(['thread-writer-locks/.coordination.lock', LOCK])
      expect(await share()).toEqual({ linked: 1, moved: 2, same: 0, kept: 0, left: 0 })
      expect([isLinked('thread-writer-locks'), files(source)]).toEqual([true, ['thread-writer-locks/.coordination.lock', LOCK]])
    })

    it('across disks: made there anew, and only then does the account\'s go', async () => {
      put(LOCK, '')
      crossing.from = `${THREAD}.lock`
      expect(await share()).toEqual({ linked: 3, moved: 1, same: 0, kept: 0, left: 0 })
      expect(files(source)).toEqual([LOCK])
    })
  })

  describe('cut short, and called again', () => {
    it('after a copy across disks was in place but before the account\'s went: that one goes, as the same', async () => {
      put(ROLLOUT, lines('a'))
      put(ROLLOUT, lines('a'), source)
      expect(await share()).toEqual({ linked: 3, moved: 0, same: 1, kept: 0, left: 0 })
      expect(files(source)).toEqual([ROLLOUT])
    })

    it('in the middle of a copy across disks: the part is made again', async () => {
      put(ROLLOUT, lines('a', 'b'))
      put(`${ROLLOUT}.harness-part`, lines('a'), source)
      crossing.from = join(home, 'sessions', '2026')
      expect(await share()).toEqual({ linked: 3, moved: 1, same: 0, kept: 0, left: 0 })
      expect(files(source)).toEqual([ROLLOUT])
      expect(read(ROLLOUT)).toBe(lines('a', 'b'))
    })

    it('with the folder set aside and no link yet: the link is made, what was written there moves, and the folder goes', async () => {
      put(`sessions.harness-aside/${ROLLOUT.slice('sessions/'.length)}`, lines('a'))
      expect(await share()).toEqual({ linked: 3, moved: 1, same: 0, kept: 0, left: 0 })
      expect(read(ROLLOUT)).toBe(lines('a'))
      expect([isLinked('sessions'), existsSync(join(home, 'sessions.harness-aside'))]).toEqual([true, false])
    })

    it('with the folder made again beside the one set aside: what both hold moves, and the link is made', async () => {
      const other = `${DAY}/rollout-2026-12-20T14-00-00-019b0000-0000-7000-8000-000000000006.jsonl`
      put(`sessions.harness-aside/${ROLLOUT.slice('sessions/'.length)}`, lines('a'))
      put(other, lines('b'))
      expect(await share()).toEqual({ linked: 3, moved: 2, same: 0, kept: 0, left: 0 })
      expect([files(source), isLinked('sessions'), existsSync(join(home, 'sessions.harness-aside'))]).toEqual([[ROLLOUT, other].sort(), true, false])
    })

    it('with the link made and the emptied folder still aside: the folder goes', async () => {
      await share({})
      mkdirSync(join(home, 'sessions.harness-aside', '2026'), { recursive: true })
      expect(await share()).toEqual({ linked: 0, moved: 0, same: 0, kept: 0, left: 0 })
      expect(existsSync(join(home, 'sessions.harness-aside'))).toBe(false)
    })
  })

  it('the log has counts and kinds, no folder, name or line of the person\'s', async () => {
    put(ROLLOUT, lines('made-up-line'))
    put(ROLLOUT, lines('made-up-other'), source)
    await share()
    expect(logged.join('\n')).not.toMatch(/made-up|accounts-codex-history|rollout-|sessions\//)
  })
})

it('a home whose conversations folder is a link of its own is left as it is, counted', async () => {
  mkdirSync(join(root, 'mine'))
  symlinkSync(join(root, 'mine'), join(home, 'sessions'), 'junction')
  expect(await share()).toEqual({ linked: 1, moved: 0, same: 0, kept: 0, left: 2 })
  expect(realpathSync(join(home, 'sessions'))).toBe(join(root, 'mine'))
})

describe('a System default that is the account\'s own place by another name (#5934)', () => {
  // Every rollout would be found there already, by its only name, and removed as the same.
  it('whose conversations folder is a link to the account\'s: nothing moves or goes, and it is counted', async () => {
    put(ROLLOUT, lines('a'))
    symlinkSync(join(home, 'sessions'), join(source, 'sessions'), 'junction')
    expect(await share()).toEqual({ linked: 1, moved: 0, same: 0, kept: 0, left: 2 })
    expect([read(ROLLOUT, home), lstatSync(join(home, 'sessions')).isDirectory()]).toEqual([lines('a'), true])
    expect(logged.join('\n')).toMatch(/left 2 · same place · waits$/m)
  })

  it('whose conversations folder is a link into the folder set aside, or into another account\'s', async () => {
    const other = join(root, 'accounts', '2')
    put(`sessions.harness-aside/${ROLLOUT.slice('sessions/'.length)}`, lines('a'))
    symlinkSync(join(home, 'sessions.harness-aside'), join(source, 'sessions'), 'junction')
    put('archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl', lines('old'))
    put('archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl', lines('old'), other)
    symlinkSync(join(other, 'archived_sessions'), join(source, 'archived_sessions'), 'junction')
    expect(await share({ ...free, homes: [home, other] })).toEqual({ linked: 0, moved: 0, same: 0, kept: 0, left: 3 })
    expect(files(home)).toEqual([
      'archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl', `sessions.harness-aside/${ROLLOUT.slice('sessions/'.length)}`,
    ])
    expect(files(other)).toEqual(['archived_sessions/rollout-2026-11-01T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl'])
  })
})

// A junction can't lead there, and every conversation would be copied onto it before that is known.
it('a System default on another computer, by its name or a drive mapped to it, is refused before anything moves, counted', async () => {
  put(ROLLOUT, lines('a'))
  expect(await shareCodexHistory({ home, source: '//server/share/.codex' }, { ...free, platform: 'win32' })).toEqual({ linked: 0, moved: 0, same: 0, kept: 0, left: 1 })
  expect(logged.join('\n')).toMatch(/left 1 · on another computer$/m)
  expect(files(home)).toEqual([ROLLOUT])
  const real = (path: string) => async (): Promise<string> => path
  expect(await Promise.all([
    onAnotherComputer('Z:\\.codex', 'win32', real('\\\\server\\share\\.codex')),
    onAnotherComputer('C:\\Users\\a\\.codex', 'win32', real('C:\\Users\\a\\.codex')),
    onAnotherComputer('//server/share/.codex', 'darwin', real('/server/share/.codex')),
  ])).toEqual([true, false, false])
})

it('a switch is offered no Codex account whose conversations are its own still, nor one not there', async () => {
  const account = (home: string | null, engine = 'codex') => ({ account: { engine, home } })
  const [unmoved, fresh] = [join(root, 'accounts', '2'), join(root, 'accounts', '3')]
  mkdirSync(join(unmoved, 'sessions'), { recursive: true })
  mkdirSync(fresh)
  await share({})
  const all = [account(null), account(home), account(unmoved), account(unmoved, 'claude'), account(join(root, 'gone')), account(fresh)]
  expect(await switchable(all)).toEqual([all[0], all[1], all[3], all[5]])
})

it('builds a lock\'s path only from a thread id in the shape Codex gives one', async () => {
  mkdirSync(join(root, 'outside'))
  const way = join(root, 'outside', 'x.lock')
  writeFileSync(way, '')
  const held = await holdWriterLocks(home, ['../../outside/x'], { platform: 'linux', procLocks: async () => '' })
  expect(held).toBeNull()
})

// A file's number is read whole: past 2^53 a Number would take it for its neighbour's (#5007). The device is left aside: on
// btrfs a subvolume's files show another device to a stat than /proc/locks says, and a lock held there must not be missed.
// An open file description's lock names no process (`-1`).
it('reads /proc/locks by the number of the file each lock is on, whole, and who holds it', () => {
  expect(lockedFiles('1: FLOCK  ADVISORY  WRITE 4242 08:01:131074 0 EOF\n2: POSIX  ADVISORY  READ 77 fd:00:12 0 EOF\n'
    + '3: -> FLOCK ADVISORY WRITE 4243 103:1a2:9007199254740993 0 EOF\n4: OFDLCK ADVISORY WRITE -1 08:01:131074 0 EOF\n'))
    .toEqual(new Map([[131074n, [4242, -1]], [12n, [77]], [9007199254740993n, [4243]]]))
})

it('on Linux, a lock is held when /proc/locks names its file\'s number, whatever device the line says', async () => {
  const lock = join(home, 'thread-writer-locks', `${THREAD}.lock`)
  mkdirSync(dirname(lock), { recursive: true })
  writeFileSync(lock, '')
  const { ino } = statSync(lock, { bigint: true })
  const hold = (text: string) => holdWriterLocks(home, undefined, { platform: 'linux', procLocks: async () => text })
  // Taken for held wrongly, a move only waits; a holder missed could lose a conversation's writes.
  expect(await hold(`1: FLOCK  ADVISORY  WRITE 4242 00:2f:${ino} 0 EOF\n`)).toBeNull()
  expect(await hold(`1: FLOCK  ADVISORY  WRITE 4242 00:2f:${ino + 1n} 0 EOF\n`)).not.toBeNull()
})

/** [path] held as Codex holds a writer lock, from another open of it. */
async function holdAsCodex(path: string): Promise<FileHandle> {
  return open(path, 2 | (process.platform === 'win32' ? 0x1000_0000 : 0x20))
}
