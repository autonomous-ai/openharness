/** The eval's home, on dummy logins in temp folders; the account is a stand-in folder. No Codex runs here. */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync,
  rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { homeFiles } from './lib/codexForeign.js'
import {
  authFault, beside, clear, HOME_MARK, isRetired, leaveHome, link, linked as isLinked, linkSessions, makeHome, newTemps, openHome, ownerOf, retire, running,
  setRunning, startFault, takeHome, tellStaged, unlinkAuth, type EvalHome, type Owner, type Running,
} from './lib/codexHome.js'
import { psOf } from './testing/codexFake.js'

const seen = vi.hoisted(() => ({
  account: null as string | null,
  /** Each filesystem call of the code under test, and every text it was given. */
  calls: null as string[][] | null,
  /** Called before each of them; 'skip' keeps it from the disk. */
  before: null as ((name: string, path: string) => 'skip' | void) | null,
  /** The one path that stat says is another user's. */
  theirs: null as string | null,
  /** The random part of the next name. */
  random: null as string | null,
}))

vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  const randomUUID = () => seen.random ?? crypto.randomUUID()
  return { ...crypto, randomUUID, default: { ...crypto, randomUUID } }
})

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...(seen.account ? { homedir: seen.account } : {}) })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const { homedir } = (await vi.importActual<typeof import('node:os')>('node:os')).userInfo()
  const watch = (name: string, call: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
    const texts = args.filter((arg) => typeof arg === 'string')
    // The person's own folders never meet a test, whatever the code under it does.
    if (texts.some((text) => /^\/\.(codex|harness)/i.test(text.startsWith(homedir) ? text.slice(homedir.length) : ''))) throw new Error('a real folder')
    seen.calls?.push([name, ...texts])
    const { before } = seen
    if (before) {
      // What it does itself is not watched.
      seen.before = null
      const answer = before(name, String(args[0]))
      seen.before = before
      if (answer === 'skip') return undefined
    }
    const result = call(...args)
    return /^l?statSync$/.test(name) && args[0] === seen.theirs ? Object.assign(result as object, { uid: process.getuid!() + 1 }) : result
  }
  const watched: Record<string, unknown> = { ...fs }
  for (const [name, call] of Object.entries(fs)) {
    if (typeof call !== 'function' || !/^[a-z]/.test(name)) continue
    const native = (call as typeof fs.realpathSync).native as ((...args: unknown[]) => unknown) | undefined
    watched[name] = Object.assign(watch(name, call as never), native && { native: watch(`${name}.native`, native) })
  }
  return { ...watched, default: watched }
})

const LOGIN = '{"dummy":"fake@example.invalid"}\n'
/** macOS names one folder twice, and realpath takes both. */
const TWICE = '/System/Volumes/Data'
const UID = process.getuid!()
/** What is added to a name: 122 random bits. */
const RANDOM = /^-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

let dir: string
let account: string
/** The login's folder, with files of its own in it. */
let store: string
let auth: string
/** Somebody else's folder, which a link may lead to. */
let outside: string
/** The folder the homes lie in. */
let homes: string

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-home-')))
  account = join(dir, 'account')
  store = join(dir, 'store')
  auth = join(store, 'auth.json')
  outside = join(dir, 'outside')
  homes = join(dir, 'homes')
  for (const path of [join(account, '.codex'), store, join(outside, 'deep'), homes]) mkdirSync(path, { recursive: true })
  writeFileSync(join(account, '.codex', 'installation_id'), 'the account\'s\n')
  writeFileSync(auth, LOGIN, { mode: 0o600 })
  for (const name of ['config.toml', '.auth-old', 'auth.json.lock']) writeFileSync(join(store, name), `${name}\n`)
  for (const name of ['kept', 'deep/kept']) writeFileSync(join(outside, name), `${name}\n`)
})

afterEach(() => {
  seen.account = null
  seen.calls = null
  seen.before = null
  seen.theirs = null
  seen.random = null
  vi.unstubAllEnvs()
  execFileSync('/bin/chmod', ['-R', 'u+rwx', dir])
  rmSync(dir, { recursive: true, force: true })
})

/** A file's text, or that it is closed. */
function textOf(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return 'closed'
  }
}

/** Everything under a folder: what it is, its inode, and what it holds. */
function tree(folder = dir, under = ''): Record<string, string> {
  const all: Record<string, string> = {}
  for (const name of readdirSync(join(folder, under)).sort()) {
    const path = join(folder, under, name)
    const stat = lstatSync(path)
    const what = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : stat.isFile() ? `${stat.nlink} ${stat.mtimeMs} ${textOf(path)}` : 'no file'
    all[join(under, name)] = `${(stat.mode & 0o7777).toString(8)} ${stat.ino} ${what}`
    if (stat.isDirectory()) Object.assign(all, tree(folder, join(under, name)))
  }
  return all
}

const mode = (path: string) => (lstatSync(path).mode & 0o7777).toString(8)
const names = (folder: string) => readdirSync(folder).sort()

/** The filesystem calls a call makes, and no others. */
function watched(call: () => unknown): string[][] {
  seen.calls = []
  try {
    call()
    return seen.calls
  } finally {
    seen.calls = null
  }
}

/** The refusal a call ends in, which left everything as it was. A call that is not refused fails the test. */
function refusal(call: () => unknown): { exit: number; message: string } {
  const before = tree()
  let error: unknown
  try {
    call()
  } catch (thrown) {
    error = thrown
  }
  expect((error as Error | undefined)?.name, `${error ?? 'it was not refused'}`).toBe('Refused')
  expect(tree()).toEqual(before)
  const { exit, message } = error as Error & { exit: number }
  // It is printed, and holds no path.
  expect(message).not.toContain(dir)
  return { exit, message }
}

/** A home of this test's, opened on the dummy login, or for a stub. */
const opened = (login: string | null = auth, name = 'home') => openHome(makeHome(join(homes, name), account), login, account)
/** The same on the login, with its link there. */
function linked(): EvalHome {
  const h = opened()
  symlinkSync(auth, inHome(h, 'auth.json'))
  return h
}
const inHome = (h: EvalHome, name: string) => join(h.dir, name)

describe('makeHome', () => {
  it('makes a home 0700 with its mark, by its real path', () => {
    symlinkSync(dir, join(dir, 'way'))
    // Closed to others from its first moment, not once it is there.
    let first = ''
    seen.before = (name, path) => { if (/^(chmod|write)/.test(name)) first ||= mode(path) }
    const home = makeHome(join(dir, 'way', 'new'), account)
    seen.before = null
    expect(first).toBe('700')
    expect(dirname(home)).toBe(dir)
    expect(basename(home).slice(0, 3)).toBe('new')
    expect(basename(home).slice(3)).toMatch(RANDOM)
    expect(mode(home)).toBe('700')
    expect(names(home)).toEqual([HOME_MARK])
    expect(readFileSync(join(home, HOME_MARK), 'utf8')).toMatch(/^\{.*\}\n$/)
    expect(mode(join(home, HOME_MARK))).toBe('600')
    expect(openHome(home, null, account)).toEqual({ dir: home, auth: null })
  })

  it('makes another home each time it is given the same path, and none at that path, so one that was removed is not made again', () => {
    const given = join(dir, 'home')
    const homes = [makeHome(given, account), makeHome(given, account)]
    for (const home of homes) expect(openHome(home, null, account)).toEqual({ dir: home, auth: null })
    rmSync(homes[0]!, { recursive: true })
    homes.push(makeHome(given, account), makeHome(`${given}/`, account))
    expect(new Set(homes).size).toBe(4)
    for (const home of homes) expect(home.slice(given.length)).toMatch(RANDOM)
    expect(existsSync(given)).toBe(false)
    expect(refusal(() => openHome(given, null, account)).exit).toBe(2)
  })

  it.each<[string, (at: string) => void]>([
    ['an empty folder', (at) => mkdirSync(at, { mode: 0o700 })],
    ['a file', (at) => writeFileSync(at, '')],
    ['a link to an empty folder', (at) => { mkdirSync(join(dir, 'empty')); symlinkSync(join(dir, 'empty'), at) }],
    ['a link to nothing', (at) => symlinkSync(join(dir, 'gone'), at)],
    ['a home it made', () => makeHome(join(dir, 'home'), account)],
  ])('makes a home of no path that was there, its random part and all: %s', (_, put) => {
    seen.random = 'r'
    put(join(dir, 'home-r'))
    expect(refusal(() => makeHome(join(dir, 'home'), account))).toEqual({ exit: 2, message: 'the home was there before' })
  })

  it('makes a home of no folder that came between the look and the making', () => {
    seen.random = 'r'
    seen.before = (name, path) => { if (name === 'mkdirSync') mkdirSync(path, { mode: 0o755 }) }
    expect(() => makeHome(join(dir, 'home'), account)).toThrow('EEXIST')
    seen.before = null
    expect(names(join(dir, 'home-r'))).toEqual([])
    expect(mode(join(dir, 'home-r'))).toBe('755')
  })

  // A home is used by one runner alone: an empty folder may be one that was cleared, and somebody may know it by its path.
  it.each<[string, () => string]>([
    ['an empty folder', () => { mkdirSync(join(dir, 'empty')); return join(dir, 'empty') }],
    ['an empty folder of its own mode', () => { mkdirSync(join(dir, 'empty'), { mode: 0o700 }); return join(dir, 'empty') }],
    ['an empty folder in other letters', () => { mkdirSync(join(dir, 'empty')); return join(dir, 'EMPTY') }],
    ['an empty folder given through a link', () => { mkdirSync(join(dir, 'empty')); symlinkSync(join(dir, 'empty'), join(dir, 'a-link')); return join(dir, 'a-link') }],
    ['a home it made, emptied', () => { const home = makeHome(join(dir, 'home'), account); unlinkSync(join(home, HOME_MARK)); return home }],
  ])('makes a home of no folder that was there before: %s', (_, path) => {
    const at = path()
    expect(refusal(() => makeHome(at, account))).toEqual({ exit: 2, message: 'the home was there before' })
  })

  it.each(['sessions', 'SESSIONS', 'se\u017fsions', 'se\u00dfions', 'se\u1e9eions', 'sessions/home', 'sessions/deep/home', 'through/home'])(
    "makes none at %s: by a folder named sessions in its path the Harness daemon knows the one above it", (name) => {
      mkdirSync(join(dir, 'x', 'sessions', 'deep'), { recursive: true })
      symlinkSync(join(dir, 'x', 'sessions'), join(dir, 'x', 'through'))
      const at = name.includes('/') ? join(dir, 'x', name) : join(dir, name)
      expect(refusal(() => makeHome(at, account))).toEqual({ exit: 2, message: expect.stringMatching(/ has a folder named sessions in its path$/) })
    })

  // Each is refused with exit 2, and nothing is made or changed.
  it.each<[string, () => string]>([
    ["the account's home", () => account],
    ["one inside the account's home", () => join(account, 'home')],
    ["one inside the account's home, in other letters", () => join(dir, 'ACCOUNT', 'home')],
    ["one deep inside the account's home", () => join(account, '.codex', 'home')],
    ["one whose name in the account's home starts with two dots", () => join(account, '..home')],
    ["one inside the account's home through a link", () => { symlinkSync(account, join(dir, 'way')); return join(dir, 'way', 'home') }],
    ["one in a folder of the account's home through a link", () => { mkdirSync(join(account, 'deep')); symlinkSync(join(account, 'deep'), join(dir, 'way')); return join(dir, 'way', 'home') }],
    ["one inside the account's home, named twice", () => `${TWICE}${account}/home`],
    ['one named twice', () => `${TWICE}${dir}/home`],
    ['one inside a git work tree', () => { mkdirSync(join(dir, 'work', '.git'), { recursive: true }); return join(dir, 'work', 'home') }],
    ['one deep inside a git work tree', () => { mkdirSync(join(dir, 'work', '.git'), { recursive: true }); mkdirSync(join(dir, 'work', 'sub')); return join(dir, 'work', 'sub', 'home') }],
    ["one inside a linked work tree's folder", () => { mkdirSync(join(dir, 'work')); writeFileSync(join(dir, 'work', '.git'), 'gitdir: x\n'); return join(dir, 'work', 'home') }],
    ['a folder with a file in it', () => { mkdirSync(join(dir, 'full')); writeFileSync(join(dir, 'full', 'a'), ''); return join(dir, 'full') }],
    ['a folder with a folder in it', () => { mkdirSync(join(dir, 'full', 'a'), { recursive: true }); return join(dir, 'full') }],
    ['a folder with a link to nothing in it', () => { mkdirSync(join(dir, 'full')); symlinkSync('/nowhere', join(dir, 'full', 'a')); return join(dir, 'full') }],
    ['a home it made', () => makeHome(join(dir, 'home'), account)],
    ['a file', () => auth],
    ['a link to nothing', () => { symlinkSync('/nowhere', join(dir, 'gone')); return join(dir, 'gone') }],
    ['one whose parent is not there', () => join(dir, 'gone', 'home')],
    ['one whose parent is a file', () => join(auth, 'home')],
    ['a path that is not absolute', () => relative(process.cwd(), join(dir, 'home'))],
    ['no path', () => ''],
    ["another user's folder", () => { mkdirSync(join(dir, 'empty')); seen.theirs = join(dir, 'empty'); return join(dir, 'empty') }],
  ])('refuses %s', (_, path) => {
    const at = path()
    expect(refusal(() => makeHome(at, account)).exit).toBe(2)
  })
})

describe("the account's home", () => {
  it('is seen in the text of the path, before any filesystem call', () => {
    for (const path of [account, join(account, 'x', 'y'), join(account, '..x'), join(dir, 'Account', 'Library', 'Keychains', 'x')]) {
      for (const call of [() => makeHome(path, account), () => openHome(path, null, account)]) {
        expect(watched(() => expect(call).toThrow())).toEqual([])
      }
    }
  })

  it('is never looked into where a link leads there', () => {
    symlinkSync(join(account, '.codex'), join(dir, 'way'))
    for (const call of [() => makeHome(join(dir, 'way', 'x', 'home'), account), () => openHome(join(dir, 'way', 'x'), null, account)]) {
      const calls = watched(() => expect(call).toThrow())
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.flat().filter((text) => text.startsWith(join(dir, 'way', '/')) || text.startsWith(join(account, '.codex')))).toEqual([])
    }
  })

  it("is the operating system's, never $HOME", () => {
    const home = makeHome(join(dir, 'home'), account)
    renameSync(home, join(account, 'home'))
    vi.stubEnv('HOME', outside)
    seen.account = account
    expect(refusal(() => makeHome(join(account, 'new'))).exit).toBe(2)
    expect(refusal(() => openHome(join(account, 'home'), null)).exit).toBe(2)
    const other = makeHome(join(outside, 'home'))
    expect(dirname(other)).toBe(outside)
    expect(openHome(other, null).dir).toBe(other)
  })
})

describe('openHome', () => {
  it("opens a marked 0700 folder of this user's, by its real path", () => {
    const home = makeHome(join(dir, 'home'), account)
    symlinkSync(home, join(dir, 'way'))
    for (const path of [home, join(dir, 'way'), join(dir, basename(home).toUpperCase()), `${home}/`]) {
      expect(openHome(path, auth, account)).toEqual({ dir: home, auth })
      expect(openHome(path, null, account)).toEqual({ dir: home, auth: null })
    }
  })

  it.each<[string, (home: string) => string | void]>([
    ['one with no mark', (home) => unlinkSync(join(home, HOME_MARK))],
    ['one whose mark is a link', (home) => { renameSync(join(home, HOME_MARK), join(dir, 'mark')); symlinkSync(join(dir, 'mark'), join(home, HOME_MARK)) }],
    ['one whose mark has a second name', (home) => linkSync(join(home, HOME_MARK), join(dir, 'mark'))],
    ['one whose mark is a folder', (home) => { unlinkSync(join(home, HOME_MARK)); mkdirSync(join(home, HOME_MARK)) }],
    ['one others may enter', (home) => chmodSync(home, 0o711)],
    ['one others may read', (home) => chmodSync(home, 0o744)],
    ['one its user may not write in', (home) => chmodSync(home, 0o500)],
    ['one with more than 0700', (home) => chmodSync(home, 0o1700)],
    ["another user's", (home) => { seen.theirs = home }],
    ['a file', () => auth],
    ['a folder nothing made', () => outside],
    ['none', () => join(dir, 'none')],
    ['a path that is not absolute', (home) => relative(process.cwd(), home)],
    ['one named twice', (home) => `${TWICE}${home}`],
    ["one inside the account's home", (home) => { renameSync(home, join(account, 'home')); return join(account, 'home') }],
    ["one inside the account's home through a link", (home) => { renameSync(home, join(account, 'home')); symlinkSync(account, join(dir, 'way')); return join(dir, 'way', 'home') }],
    ['one inside a git work tree', (home) => { mkdirSync(join(dir, '.git')); return home }],
    ['one with a folder named sessions in its path', (home) => { mkdirSync(join(dir, 'sessions')); renameSync(home, join(dir, 'sessions', 'home')); return join(dir, 'sessions', 'home') }],
    // Somebody may know the path it now has, and the mark is none of this folder's.
    ['one moved since it was made', (home) => { renameSync(home, join(dir, 'moved')); return join(dir, 'moved') }],
    ['one made anew at its path, with the mark of the first', (home) => { const mark = readFileSync(join(home, HOME_MARK)); rmSync(home, { recursive: true }); mkdirSync(home, { mode: 0o700 }); writeFileSync(join(home, HOME_MARK), mark) }],
    ['one with the mark of another home', (home) => writeFileSync(join(home, HOME_MARK), readFileSync(join(makeHome(join(dir, 'another'), account), HOME_MARK)))],
    ['one with a mark of no home', (home) => writeFileSync(join(home, HOME_MARK), '{"running":null}\n')],
    ['one with an empty mark', (home) => writeFileSync(join(home, HOME_MARK), '')],
  ])('refuses %s', (_, change) => {
    const home = makeHome(join(dir, 'home'), account)
    const path = change(home) ?? home
    for (const login of [null, auth]) expect(refusal(() => openHome(path, login, account)).exit).toBe(2)
  })

  it.each<[string, (at: string) => void]>([
    ['a file', (at) => writeFileSync(at, LOGIN)],
    ['a file in other letters', (at) => writeFileSync(join(dirname(at), 'AUTH.JSON'), LOGIN)],
    ['an empty file', (at) => writeFileSync(at, '')],
    ['a link to a login', (at) => symlinkSync(auth, at)],
    ['a link to nothing', (at) => symlinkSync('/nowhere', at)],
    ['a folder', (at) => mkdirSync(at)],
  ])('a stub home holds no auth.json: %s there refuses with exit 2', (_, put) => {
    const home = makeHome(join(dir, 'home'), account)
    put(join(home, 'auth.json'))
    expect(refusal(() => openHome(home, null, account)).exit).toBe(2)
  })

  it('opens a home as a run that died left it, with all the runner staged', () => {
    const h = linked()
    leave(h)
    expect(openHome(h.dir, auth, account)).toEqual(h)
    expect(existsSync(inHome(h, 'config.toml'))).toBe(true)
  })

  it('opens a home that still has its link, and only a pass on that login takes it on', () => {
    const h = linked()
    writeFileSync(join(outside, 'auth.json'), LOGIN)
    link(openHome(h.dir, auth, account))
    expect(refusal(() => link(openHome(h.dir, join(outside, 'auth.json'), account))).exit).toBe(6)
  })

  it.each<[string, (home: string) => string]>([
    ['one that is not there', () => join(store, 'none')],
    ['a link', () => { symlinkSync(auth, join(dir, 'a-link')); return join(dir, 'a-link') }],
    ['a folder', () => store],
    ["another user's", () => { seen.theirs = auth; return auth }],
    ['one with a second name', () => { linkSync(auth, join(dir, 'second')); return auth }],
    ['one not given by its real path', () => { symlinkSync(store, join(dir, 'way')); return join(dir, 'way', 'auth.json') }],
    ["the home's own auth.json", (home) => { writeFileSync(join(home, 'auth.json'), LOGIN); return join(home, 'auth.json') }],
    ['one deep inside the home', (home) => { mkdirSync(join(home, 'a', 'b'), { recursive: true }); writeFileSync(join(home, 'a', 'b', 'x'), LOGIN); return join(home, 'a', 'b', 'x') }],
  ])('refuses a login no cleanup may be near: %s', (_, login) => {
    const home = makeHome(join(dir, 'home'), account)
    const file = login(home)
    expect(refusal(() => openHome(home, file, account)).exit).toBe(2)
  })
})

/** What a kept name may be in place of the file that is meant: nothing is read through it, kept for it or removed. */
const NOT_PLAIN: [string, (at: string) => void][] = [
  ['a link to a file', (at) => symlinkSync(join(outside, 'kept'), at)],
  ['a link to a folder', (at) => symlinkSync(outside, at)],
  ['a link to nothing', (at) => symlinkSync('/nowhere', at)],
  ['a folder', (at) => { mkdirSync(at); writeFileSync(join(at, 'left'), 'left for the next run\n') }],
  ['a second name of a file', (at) => linkSync(join(outside, 'kept'), at)],
  ['a pipe', (at) => { execFileSync('/usr/bin/mkfifo', [at]) }],
]
const KEPT = ['auth.lock', 'auth.json.lock', '.auth-Ab1xYz', 'installation_id', HOME_MARK]

describe.each(KEPT)('%s, kept by its name', (name) => {
  it.each(NOT_PLAIN)('that is %s refuses the home (2) and stops a clear (6), which removes nothing', (_, put) => {
    const h = linked()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    rmSync(inHome(h, name), { force: true })
    put(inHome(h, name))
    const [two, six] = [() => openHome(h.dir, auth, account), () => clear(h)].map((call) => refusal(call))
    expect([two!.exit, six!.exit]).toEqual([2, 6])
    expect(two!.message).toContain(name)
    expect(existsSync(inHome(h, 'history.jsonl'))).toBe(true)
  })
})

/** What keeps a Codex that refreshed the login from saving it, where the server takes the old token no more. */
const UNSAVED: [string, () => void, RegExp][] = [
  ['closed to writing', () => chmodSync(auth, 0o400), /^the login cannot be written$/],
  ['closed to all', () => chmodSync(auth, 0o000), /^the login cannot be written$/],
  ['with a flag that keeps it as it is', () => { execFileSync('/usr/bin/chflags', ['uchg', auth]) }, /^the login cannot be written$/],
  ['with a flag that lets it grow alone', () => { execFileSync('/usr/bin/chflags', ['uappnd', auth]) }, /^the login cannot be written$/],
  ['in a folder closed to writing', () => chmodSync(store, 0o500), /^the login's folder cannot be written$/],
  ['in a folder with a flag that keeps it as it is', () => { execFileSync('/usr/bin/chflags', ['uchg', store]) }, /^the login's folder cannot be written$/],
  ['with a folder at its lock', () => { unlinkSync(`${auth}.lock`); mkdirSync(`${auth}.lock`) }, /^the login's lock is not its own$/],
  ['with a link at its lock', () => { unlinkSync(`${auth}.lock`); symlinkSync(join(outside, 'kept'), `${auth}.lock`) }, /^the login's lock is not its own$/],
  ['with a link to nothing at its lock', () => { unlinkSync(`${auth}.lock`); symlinkSync('/nowhere', `${auth}.lock`) }, /^the login's lock is not its own$/],
  ['with a pipe at its lock', () => { unlinkSync(`${auth}.lock`); execFileSync('/usr/bin/mkfifo', [`${auth}.lock`]) }, /^the login's lock is not its own$/],
  ["with another user's file at its lock", () => { seen.theirs = `${auth}.lock` }, /^the login's lock is not its own$/],
  ['with a lock that is closed to writing', () => chmodSync(`${auth}.lock`, 0o400), /^the login's lock is not its own$/],
  ['with a lock that is closed to reading', () => chmodSync(`${auth}.lock`, 0o200), /^the login's lock is not its own$/],
  ['with a lock that a flag keeps as it is', () => { execFileSync('/usr/bin/chflags', ['uchg', `${auth}.lock`]) }, /^the login's lock is not its own$/],
]

describe('a login that cannot be saved', () => {
  afterEach(() => { spawnSync('/usr/bin/chflags', ['nouchg,nouappnd', store, auth, `${auth}.lock`]) })

  it.each(UNSAVED)('is refused before anything starts: %s', (_, change, word) => {
    const h = opened()
    change()
    expect(authFault(auth, UID, outside)).toMatch(word)
    expect(refusal(() => openHome(h.dir, auth, account))).toEqual({ exit: 2, message: expect.stringMatching(word) })
    expect(refusal(() => link(h))).toEqual({ exit: 6, message: expect.stringMatching(word) })
    expect(startFault(h)).toMatch(word)
    expect(existsSync(inHome(h, 'auth.json'))).toBe(false)
    // A stub's has none.
    expect(startFault(opened(null, 'stub'))).toBeNull()
  })

  it.each(UNSAVED)('keeps no cleanup from its home and its link: %s', (_, change) => {
    const h = linked()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    change()
    clear(h)
    expect(unlinkAuth(h)).toBe('unlinked')
    expect(names(h.dir)).toEqual([HOME_MARK])
  })

  // As 0.172.0 names it (codex-rs/login/src/auth/storage_commit.rs at rust-v0.172.0).
  it.each([['other.json', 'other.json.lock'], ['login', 'login.json.lock'], ['a.b.c', 'a.b.json.lock']])('is asked of %s at the name of its own lock, %s', (name, lock) => {
    const file = join(store, name)
    writeFileSync(file, LOGIN)
    expect(authFault(file, UID, outside)).toBeNull()
    mkdirSync(join(store, lock))
    expect(authFault(file, UID, outside)).toBe("the login's lock is not its own")
  })

  it.each<[string, () => void]>([['with no lock', () => unlinkSync(`${auth}.lock`)], ['that nobody may read', () => chmodSync(auth, 0o200)], ['in a folder nobody may list', () => chmodSync(store, 0o300)]])(
    'is not one %s', (_, change) => {
      const h = opened()
      change()
      expect(authFault(auth, UID, outside)).toBeNull()
      expect(openHome(h.dir, auth, account)).toEqual(h)
      link(h)
      expect([startFault(h), readlinkSync(inHome(h, 'auth.json'))]).toEqual([null, auth])
    })
})

describe('a path that no profile can hold', () => {
  const UNFIT = ['*', '?', '[', ']', '\u0001', '\t', '\n', '\u007f', '\u0085']
  const WORD = 'a path to be denied holds a character a profile cannot'
  /** A folder that has it in its name. */
  function named(character: string): string {
    mkdirSync(join(dir, `a${character}b`))
    return join(dir, `a${character}b`)
  }

  it.each(UNFIT)("is refused before anything is made, of a login's folder: %#", (character) => {
    const home = makeHome(join(homes, 'home'), account)
    const file = join(named(character), 'auth.json')
    writeFileSync(file, LOGIN)
    expect(authFault(file, UID, outside)).toBe(WORD)
    expect(refusal(() => openHome(home, file, account))).toEqual({ exit: 2, message: WORD })
  })

  it.each(UNFIT)('and of a home, of a login and of a stub: %#', (character) => {
    const home = makeHome(join(named(character), 'home'), account)
    for (const login of [auth, null]) expect(refusal(() => openHome(home, login, account))).toEqual({ exit: 2, message: WORD })
  })

  it.each(UNFIT)("and of the account's home, by its real path: %#", (character) => {
    const home = makeHome(join(homes, 'home'), account)
    symlinkSync(named(character), join(dir, 'account-link'))
    for (const login of [auth, null]) expect(refusal(() => openHome(home, login, join(dir, 'account-link')))).toEqual({ exit: 2, message: WORD })
  })

  it('is refused by its text: nothing is asked of the disk for a login that has it', () => {
    expect(watched(() => expect(authFault(join(store, 'no*ne', 'auth.json'), UID, outside)).toBe(WORD))).toEqual([])
  })

  it.each(['a b', 'a\'b', 'a"b', 'a\\b', 'a(b)', 'é'])('is none with %s in it', (name) => {
    mkdirSync(join(dir, name))
    const file = join(dir, name, 'auth.json')
    writeFileSync(file, LOGIN)
    expect(authFault(realpathSync.native(file), UID, outside)).toBeNull()
    const home = makeHome(join(dir, name, 'home'), account)
    expect(openHome(home, realpathSync.native(file), account)).toEqual({ dir: home, auth: realpathSync.native(file) })
  })
})

describe('authFault', () => {
  // Read, each of these would be refused: no more than its folder's own rights is needed to ask for them.
  it.each([0o000, 0o200])('checks the login, of mode %i, by stat and access alone: nothing there is opened', (bits) => {
    chmodSync(auth, bits)
    const calls = watched(() => authFault(auth, UID, outside))
    const with_ = calls.filter((call) => call.includes(auth)).map(([name]) => name!)
    expect(with_.length).toBeGreaterThan(0)
    expect(with_.filter((name) => !['lstatSync', 'statSync', 'realpathSync.native', 'accessSync'].includes(name))).toEqual([])
    // Nothing is listed, and nothing else of its folder but the lock's name is looked at.
    expect(calls.map(([name]) => name).filter((name) => /^(readdir|open|read|copy|cp)/.test(name!))).toEqual([])
    expect(calls.flat().filter((text) => text.startsWith(`${store}/`) && text !== auth && text !== `${auth}.lock`)).toEqual([])
  })

  it.each<[string, () => [string, number?, string?], RegExp]>([
    ['a link', () => { symlinkSync(auth, join(dir, 'a-link')); return [join(dir, 'a-link')] }, /plain file/],
    ['a link to nothing', () => { symlinkSync('/nowhere', join(dir, 'a-link')); return [join(dir, 'a-link')] }, /plain file/],
    ['a folder', () => [store], /plain file/],
    ['one that is not there', () => [join(store, 'none')], /cannot be found/],
    ['one inside a file', () => [join(auth, 'x')], /cannot be found/],
    ["another user's", () => [auth, UID + 1], /another user/],
    ['one with a second name', () => { linkSync(auth, join(dir, 'second')); return [auth] }, /second name/],
    ['one through a linked folder', () => { symlinkSync(store, join(dir, 'way')); return [join(dir, 'way', 'auth.json')] }, /real path/],
    ['one in other letters', () => [join(dir, 'STORE', 'auth.json')], /real path/],
    ['one named twice', () => [`${TWICE}${auth}`], /real path/],
    ['one with a detour', () => [`${dir}/store/../store/auth.json`], /real path/],
    ['one inside the repo', () => [auth, UID, dir], /inside the repo/],
    ['one inside the repo, which is given in other letters', () => [auth, UID, join(dir, 'STORE')], /inside the repo/],
    ['one inside the repo, which is given through a link', () => { symlinkSync(store, join(dir, 'way')); return [auth, UID, join(dir, 'way')] }, /inside the repo/],
  ])('refuses %s', (_, ask, word) => {
    const [file, uid = UID, repo = outside] = ask()
    expect(authFault(file, uid, repo)).toMatch(word)
    expect(authFault(file, uid, repo)).not.toContain(dir)
  })
})

/** What may lie in place of the login's link. Each stays where it is, and so does all it leads to. */
const REPLACED: [string, (at: string) => void][] = [
  ['a file', (at) => writeFileSync(at, LOGIN)],
  ["a file with the target's name in it", (at) => writeFileSync(at, auth)],
  ['an empty file', (at) => writeFileSync(at, '')],
  ['a link elsewhere', (at) => symlinkSync(join(outside, 'kept'), at)],
  ['a link to nothing', (at) => symlinkSync('/nowhere', at)],
  ['a link to its folder', (at) => symlinkSync(store, at)],
  ['a link that reaches the login by another text', (at) => symlinkSync(`${store}/../store/auth.json`, at)],
  ['a link that reaches the login from where it lies', (at) => symlinkSync(relative(dirname(at), auth), at)],
  ['a link that reaches the login in other letters', (at) => symlinkSync(join(store, 'AUTH.JSON'), at)],
  ['a link to a longer name', (at) => symlinkSync(`${auth}.lock`, at)],
  ['a folder', (at) => mkdirSync(at)],
  ['a folder with files in it', (at) => { mkdirSync(at); writeFileSync(join(at, 'x'), LOGIN) }],
  ['a second name of the login', (at) => linkSync(auth, at)],
]

/** What may have become of the login itself. */
const TARGETS: [string, () => void][] = [
  ['removed', () => unlinkSync(auth)],
  ['moved', () => renameSync(auth, join(store, 'moved'))],
  ['replaced by a link to itself elsewhere', () => { renameSync(auth, join(outside, 'auth.json')); symlinkSync(join(outside, 'auth.json'), auth) }],
  ['replaced by a link to nothing', () => { unlinkSync(auth); symlinkSync('/nowhere', auth) }],
  ['replaced by a folder', () => { unlinkSync(auth); mkdirSync(auth) }],
  ['given a second name', () => linkSync(auth, join(outside, 'second'))],
  ['given to another user', () => { seen.theirs = auth }],
  ['put behind a link, its folder moved', () => { renameSync(store, join(dir, 'moved')); symlinkSync(join(dir, 'moved'), store) }],
  ['lost with its folder', () => rmSync(store, { recursive: true })],
]

/** What may have become of the home: each would have a cleanup work in a folder that is not the eval's. */
const HOMES: [string, (h: EvalHome) => void][] = [
  ['a link to another folder', (h) => { renameSync(h.dir, join(dir, 'moved')); symlinkSync(outside, h.dir) }],
  ['a link to itself elsewhere', (h) => { renameSync(h.dir, join(dir, 'moved')); symlinkSync(join(dir, 'moved'), h.dir) }],
  ["a link to the login's folder", (h) => { renameSync(h.dir, join(dir, 'moved')); symlinkSync(store, h.dir) }],
  ['a folder with no mark', (h) => unlinkSync(inHome(h, HOME_MARK))],
  ['a folder others may enter', (h) => chmodSync(h.dir, 0o755)],
  ['a folder with the mark of another home', (h) => writeFileSync(inHome(h, HOME_MARK), readFileSync(join(makeHome(join(dir, 'another'), account), HOME_MARK)))],
  ['in a folder that is a link', () => { renameSync(homes, join(dir, 'moved')); symlinkSync(join(dir, 'moved'), homes) }],
  ['in a folder that is a file', () => { renameSync(homes, join(dir, 'moved')); writeFileSync(homes, '') }],
  ['gone', (h) => renameSync(h.dir, join(dir, 'moved'))],
  ["another user's", (h) => { seen.theirs = h.dir }],
]

describe('link', () => {
  it('links auth.json to the login by its text, and may be asked again', () => {
    const h = opened()
    const before = tree(store)
    for (let i = 0; i < 2; i++) {
      link(h)
      expect(readlinkSync(inHome(h, 'auth.json'))).toBe(auth)
    }
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
    expect(tree(store)).toEqual(before)
  })

  it.each(REPLACED)('refuses with exit 6 on %s there, which stays', (_, put) => {
    const h = opened()
    put(inHome(h, 'auth.json'))
    expect(refusal(() => link(h)).exit).toBe(6)
  })

  it.each(TARGETS)('makes no link to a login that was %s (6)', (_, change) => {
    const h = opened()
    change()
    expect(refusal(() => link(h)).exit).toBe(6)
    expect(existsSync(inHome(h, 'auth.json'))).toBe(false)
  })

  it.each(HOMES)('makes none in a home that is now %s (6)', (_, change) => {
    const h = opened()
    change(h)
    expect(refusal(() => link(h)).exit).toBe(6)
  })

  it('makes none for a stub', () => {
    for (const [login, name, files] of [[auth, 'home', [HOME_MARK, 'auth.json']], [null, 'stub', [HOME_MARK]]] as const) {
      const h = opened(login, name)
      link(h)
      expect(names(h.dir)).toEqual([...files].sort())
    }
  })
})

/** What may lie in place of the link at `sessions`: by it the Harness daemon may know the home. */
const NOT_THE_LINK: [string, (at: string) => void][] = [
  ['an ordinary folder', (at) => mkdirSync(at)],
  ['an ordinary folder with a rollout in it', (at) => { mkdirSync(join(at, '2026'), { recursive: true }); writeFileSync(join(at, '2026', 'rollout'), '') }],
  ['a file', (at) => writeFileSync(at, 'threads')],
  ['a link to another folder', (at) => symlinkSync(outside, at)],
  ['a link to the same folder by its whole path', (at) => symlinkSync(join(dirname(at), 'threads'), at)],
  ['a link to the same folder in other letters', (at) => symlinkSync('THREADS', at)],
  ['a link to the same folder by another text', (at) => symlinkSync('./threads', at)],
  ['a link to itself', (at) => symlinkSync('sessions', at)],
  ['a link to nothing', (at) => symlinkSync('nowhere', at)],
  ['a pipe', (at) => { execFileSync('/usr/bin/mkfifo', [at]) }],
]

describe('linkSessions', () => {
  it('makes sessions a link, by its text, to an empty folder of the home with another name, and may be asked again', () => {
    for (const h of [linked(), opened(null, 'stub')]) {
      const before = names(h.dir)
      for (let i = 0; i < 2; i++) {
        linkSessions(h)
        expect(readlinkSync(inHome(h, 'sessions'))).toBe('threads')
        expect(mode(inHome(h, 'threads'))).toBe('700')
        expect(names(h.dir)).toEqual([...before, 'sessions', 'threads'].sort())
      }
      expect(names(inHome(h, 'threads'))).toEqual([])
      // Codex makes its folders through it, and the file it holds open has the other name.
      mkdirSync(inHome(h, 'sessions/2026/11/30'), { recursive: true })
      writeFileSync(inHome(h, 'sessions/2026/11/30/rollout-a.jsonl'), '')
      expect(realpathSync.native(inHome(h, 'sessions/2026/11/30/rollout-a.jsonl'))).toBe(inHome(h, 'threads/2026/11/30/rollout-a.jsonl'))
      linkSessions(h)
      expect(existsSync(inHome(h, 'threads/2026/11/30/rollout-a.jsonl')), 'a second turn keeps the first').toBe(true)
    }
  })

  it('makes the folder anew for a link that a clear left', () => {
    const h = linked()
    linkSessions(h)
    rmdirSync(inHome(h, 'threads'))
    linkSessions(h)
    expect(names(inHome(h, 'sessions'))).toEqual([])
  })

  it.each(NOT_THE_LINK)('refuses (6) %s there, which stays', (_, put) => {
    const h = linked()
    put(inHome(h, 'sessions'))
    expect(refusal(() => linkSessions(h)).exit).toBe(6)
  })

  it.each<[string, (at: string) => void]>([
    ['a file', (at) => writeFileSync(at, '')],
    ['a link to a folder', (at) => symlinkSync(outside, at)],
    ['a link to nothing', (at) => symlinkSync('/nowhere', at)],
    ['a pipe', (at) => { execFileSync('/usr/bin/mkfifo', [at]) }],
  ])('refuses (6) when the folder is %s: a rollout would be written elsewhere', (_, put) => {
    const h = linked()
    put(inHome(h, 'threads'))
    expect(refusal(() => linkSessions(h)).exit).toBe(6)
  })

  it.each(HOMES)('makes none in a home that is now %s (6)', (_, change) => {
    const h = opened()
    change(h)
    expect(refusal(() => linkSessions(h)).exit).toBe(6)
  })

  it.each(TARGETS)('makes none when the login was %s (6)', (_, change) => {
    const h = linked()
    change()
    expect(refusal(() => linkSessions(h)).exit).toBe(6)
  })

  it("says nothing of what it is for in the home's names", () => {
    const h = opened(null)
    linkSessions(h)
    for (const name of names(h.dir)) expect(name).not.toMatch(/eval|dial|skill|scenario|fake|stub|test|daemon/i)
  })
})

describe('the link at sessions', () => {
  it.each(NOT_THE_LINK)('that is %s refuses the home (2), stops a clear and a link (6), and takes no login away', (_, put) => {
    const h = linked()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    put(inHome(h, 'sessions'))
    expect(refusal(() => openHome(h.dir, auth, account))).toEqual({ exit: 2, message: 'sessions is not the link to threads' })
    for (const call of [() => clear(h), () => link(h)]) {
      expect(refusal(call)).toEqual({ exit: 6, message: 'sessions is not the link to threads' })
    }
    const before = tree()
    expect(unlinkAuth(h)).toBe('replaced')
    expect(tree()).toEqual(before)
  })

  // The disk ignores case, and takes a long s for an s: each of these is sessions to Codex.
  it.each(['SESSIONS', 'Sessions', 'se\u017fsions', 'se\u00dfions', 'SE\u1e9eIONS'])('is asked of a folder named %s too', (name) => {
    const h = opened(null)
    mkdirSync(inHome(h, name))
    expect(refusal(() => clear(h)).exit).toBe(6)
    rmdirSync(inHome(h, name))
    symlinkSync('threads', inHome(h, name))
    clear(h)
    expect(names(h.dir)).toEqual([HOME_MARK, name].sort())
  })

  it('may be missing: a home no run was staged in has none', () => {
    const h = linked()
    clear(h)
    expect(openHome(h.dir, auth, account)).toEqual(h)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
  })
})

/** What says that a home is another's too: each of these is a home no run may be in any more, whatever a clear takes away. */
const TAKEN: [string, (home: string) => void, string][] = [
  ['a marketplace', (home) => writeFileSync(join(home, 'config.toml'), 'model = "x"\n[marketplaces.openharness]\nsource_type = "local"\n'), 'config.toml has a marketplace'],
  ['a plugin', (home) => writeFileSync(join(home, 'config.toml'), '[plugins."harness-device@openharness"]\nenabled = true\n'), 'config.toml has a plugin'],
  ['a trusted hook', (home) => writeFileSync(join(home, 'config.toml'), '[hooks.state.a]\ntrusted_hash = "b"\n'), 'config.toml has a trusted hook'],
  ['a config that says nothing', (home) => writeFileSync(join(home, 'config.toml'), '= ='), 'config.toml cannot be read'],
  ['a config closed to reading', (home) => writeFileSync(join(home, 'config.toml'), '', { mode: 0 }), 'the home cannot be read'],
  ['a plugins folder', (home) => mkdirSync(join(home, 'plugins')), 'the home has a plugins folder'],
  ["the marketplaces' folder", (home) => mkdirSync(join(home, '.tmp', 'marketplaces'), { recursive: true }), 'the home has a marketplaces folder'],
  ['a link at .tmp', (home) => symlinkSync(outside, join(home, '.tmp')), 'the .tmp in the home is no folder'],
  ['a file at .tmp', (home) => writeFileSync(join(home, '.tmp'), ''), 'the .tmp in the home is no folder'],
]

describe.each([['a login', () => linked()], ['a stub', () => opened(null)]] as const)('a home of %s that is another\'s too', (_, home) => {
  it.each(TAKEN)('is opened no more (2) and cleared no more (6), so what was put there stays to be seen: %s', (__, write, message) => {
    const h = home()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    write(h.dir)
    const names_ = names(h.dir)
    expect(() => openHome(h.dir, h.auth, account)).toThrow(expect.objectContaining({ name: 'Refused', exit: 2, message }))
    expect(() => clear(h)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message }))
    expect(names(h.dir)).toEqual(names_)
  })

  it.each(TAKEN)('stays retired once a clear found it, with what was put there gone by itself: %s', (__, write) => {
    const h = home()
    write(h.dir)
    expect(() => clear(h)).toThrow()
    for (const name of ['config.toml', 'plugins', '.tmp']) rmSync(inHome(h, name), { recursive: true, force: true })
    expect(() => openHome(h.dir, h.auth, account)).toThrow(expect.objectContaining({ exit: 2, message: 'the .home-mark in the home is not its own' }))
    expect(isRetired(h)).toBe(true)
  })

  it.each(TAKEN)('its link is taken all the same: %s', (__, write) => {
    const h = home()
    write(h.dir)
    expect(unlinkAuth(h)).toBe(h.auth === null ? 'absent' : 'unlinked')
  })
})

/** What a run may leave in its home, with names near the kept ones. */
const LEFT = [
  'config.toml', 'hooks.json', 'history.jsonl', 'AGENTS.md', '.hidden', 'auth.json.bak', 'auth.json.lock.old', 'xauth.json', 'auth', 'auth.lock.1',
  '.auth', 'x.auth-1', 'installation_id.old', 'my_installation_id', `${HOME_MARK}.old`, `x${HOME_MARK}`, 'home-mark', '-rf', 'a\nb',
  'auth.json\n', 'installation_id\n', 'x\nauth.lock', 'x\n.auth-1', 'xauth-1', 'authxjson', 'auth.jsonxlock', 'authxlock', 'xhome-mark',
]

/** Leaves all that in the home, folders and links with it, and the kept files. */
function leave(h: EvalHome): void {
  for (const name of LEFT) writeFileSync(inHome(h, name), `# ${name} of a run\n`)
  for (const name of KEPT.filter((kept) => kept !== HOME_MARK)) writeFileSync(inHome(h, name), `${name}, kept\n`)
  for (const name of ['threads/2026/11', 'skills/one', 'log', 'sub/.git', 'sub/auth.json', 'sub/sessions']) mkdirSync(inHome(h, name), { recursive: true })
  symlinkSync('threads', inHome(h, 'sessions'))
  for (const name of ['sessions/2026/11/rollout', 'sessions.old', 'skills/one/SKILL.md', 'log/auth.lock', 'log/installation_id', `log/${HOME_MARK}`, 'log/.auth-x']) {
    writeFileSync(inHome(h, name), 'of a run\n')
  }
  symlinkSync(outside, inHome(h, 'skills-link'))
  symlinkSync(outside, inHome(h, 'skills/two'))
  symlinkSync(store, inHome(h, 'the-login'))
  symlinkSync(auth, inHome(h, 'copy.json'))
  symlinkSync(auth, inHome(h, 'sub/auth.json/auth.json'))
  symlinkSync('/nowhere', inHome(h, 'gone'))
  symlinkSync('/nowhere', inHome(h, 'log/gone'))
  symlinkSync(join(outside, 'kept'), inHome(h, 'a-file'))
  linkSync(join(outside, 'kept'), inHome(h, 'a-second-name'))
  execFileSync('/usr/bin/mkfifo', [inHome(h, 'a-pipe')])
}

/** The kept part of a home's tree. */
const keptOf = (h: EvalHome) => Object.fromEntries(Object.entries(tree(h.dir)).filter(([name]) => [...KEPT, 'auth.json', 'sessions'].includes(name)))
/** Outside's files by their bytes: a name fewer is the one thing that may change. */
const bytes = (folder: string) => Object.entries(tree(folder)).map(([name, what]) => [name, what.replace(/^(\d+ \d+) \d+ /, '$1 ')])

describe('clear', () => {
  it("removes everything but auth.json, auth.lock, auth.json.lock, .auth-*, installation_id, the mark and the link at sessions, follows no link, and leaves the login's target byte for byte, its inode, its folder's other files and the link", () => {
    const h = linked()
    leave(h)
    const [login, kept, others] = [tree(store), keptOf(h), bytes(outside)]
    expect(Object.keys(kept)).toHaveLength(KEPT.length + 2)
    expect(readFileSync(inHome(h, 'threads/2026/11/rollout'), 'utf8')).toBe('of a run\n')
    clear(h)
    expect(tree(h.dir)).toEqual(kept)
    expect(tree(store)).toEqual(login)
    expect(readFileSync(inHome(h, 'auth.json'), 'utf8')).toBe(LOGIN)
    expect(bytes(outside)).toEqual(others)
    clear(h)
    expect(tree(h.dir)).toEqual(kept)
  })

  it("does the same in a stub's home, which has no auth.json", () => {
    const h = opened(null)
    leave(h)
    const [kept, others] = [keptOf(h), bytes(outside)]
    expect(Object.keys(kept)).toHaveLength(KEPT.length + 1)
    clear(h)
    expect(tree(h.dir)).toEqual(kept)
    expect(bytes(outside)).toEqual(others)
  })

  it('does the same before the link is made and after it is gone', () => {
    const h = opened()
    for (const step of [() => {}, () => { link(h); expect(unlinkAuth(h)).toBe('unlinked') }]) {
      step()
      writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
      clear(h)
      expect(names(h.dir)).toEqual([HOME_MARK])
    }
  })

  // The disk ignores case, and takes a long s for an s: each of these is the kept name to Codex.
  it.each(['AUTH.LOCK', 'auth.j\u017fon.lock', '.AUTH-x', 'INSTALLATION_ID', 'in\u017ftallation_id'])(
    'keeps a file named %s', (name) => {
      const h = opened(null)
      writeFileSync(inHome(h, name), 'kept\n')
      const before = tree(h.dir)
      writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
      clear(h)
      expect(tree(h.dir)).toEqual(before)
    })

  it.each(['AUTH.JSON', 'auth.j\u017fon'])("stops on the login's link when its name is now %s, and removes nothing", (name) => {
    const h = linked()
    renameSync(inHome(h, 'auth.json'), inHome(h, name))
    expect(names(h.dir)).toContain(name)
    expect(refusal(() => clear(h)).exit).toBe(6)
  })

  it.each(REPLACED)("stops (6) and removes nothing when the login's link was replaced by %s", (_, put) => {
    const h = linked()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    unlinkSync(inHome(h, 'auth.json'))
    put(inHome(h, 'auth.json'))
    expect(refusal(() => clear(h)).exit).toBe(6)
  })

  // A run there is ended by signals, which a run that holds a login never gets.
  it.each<[string, (at: string) => void]>([
    ...REPLACED, ['a link to the login', (at) => symlinkSync(auth, at)], ['a file in other letters', (at) => writeFileSync(join(dirname(at), 'AUTH.JSON'), LOGIN)],
    ['a file by a long s', (at) => writeFileSync(join(dirname(at), 'auth.jſon'), LOGIN)],
  ])("a stub's home that has come to hold a login is cleared and staged no more (6), and all stays: %s", (_, put) => {
    const h = opened(null)
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    put(inHome(h, 'auth.json'))
    for (const call of [clear, linkSessions, link]) expect(refusal(() => call(h))).toEqual({ exit: 6, message: "a stub's home holds no auth.json" })
    expect(isLinked(h)).toBe(false)
  })

  it.each(TARGETS)('stops (6) and removes nothing when the login was %s', (_, change) => {
    const h = linked()
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    change()
    expect(refusal(() => clear(h)).exit).toBe(6)
  })

  describe.each([['a login', () => linked()], ['a stub', () => opened(null)]] as const)('of %s', (_, home) => {
    it.each(HOMES)('stops (6) and removes nothing when the home is now %s', (__, change) => {
      const h = home()
      writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
      change(h)
      expect(refusal(() => clear(h)).exit).toBe(6)
    })
  })

  // The first of them is looked at once before, for what says that the home is another's too.
  it.each([['config.toml', 2], ['history.jsonl', 1]])('stops (6) when another folder is at its path by the time %s is to go: nothing of that one goes', (name, nth) => {
    const h = linked()
    for (const one of ['config.toml', 'history.jsonl']) writeFileSync(inHome(h, one), '# of a run\n')
    writeFileSync(join(store, 'history.jsonl'), 'of the login\n')
    const before = tree(store)
    seen.before = (call, path) => {
      if (call !== 'lstatSync' || path !== inHome(h, name) || --nth !== 0) return
      renameSync(h.dir, join(dir, 'moved'))
      symlinkSync(store, h.dir)
    }
    expect(() => clear(h)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: 'the home is no folder of its own' }))
    seen.before = null
    expect(tree(store)).toEqual(before)
    expect(lstatSync(h.dir).isSymbolicLink(), 'it was put there').toBe(true)
  })

  it('stops (6) when something is still there after it, and goes on when something went by itself', () => {
    const h = linked()
    const left = () => { for (const name of ['a', 'b', 'c']) mkdirSync(inHome(h, name), { recursive: true }) }
    left()
    writeFileSync(inHome(h, 'b/locked'), 'of a run\n')
    chmodSync(inHome(h, 'b'), 0o500)
    expect(() => clear(h)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6 }))
    // The one that cannot go keeps none of the others.
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json', 'b'].sort())
    chmodSync(inHome(h, 'b'), 0o700)
    // As Node 24's rmSync, which leaves a link to nothing and says nothing.
    left()
    seen.before = (name) => /^(rm|unlink)/.test(name) ? 'skip' : undefined
    expect(() => clear(h)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6 }))
    seen.before = (name, path) => { if (/^(rm|unlink)/.test(name)) rmSync(path, { recursive: true, force: true }) }
    clear(h)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
    expect(readFileSync(auth, 'utf8')).toBe(LOGIN)
  })
})

describe('installation_id', () => {
  it('is kept through clear, byte for byte', () => {
    for (const h of [linked(), opened(null, 'stub')]) {
      const id = Buffer.from([0x31, 0x2d, 0x00, 0xff, 0x0a])
      writeFileSync(inHome(h, 'installation_id'), id)
      const { ino } = lstatSync(inHome(h, 'installation_id'))
      for (const again of [h, openHome(h.dir, h.auth, account)]) {
        writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
        clear(again)
        expect(existsSync(inHome(h, 'history.jsonl'))).toBe(false)
      }
      expect(readFileSync(inHome(h, 'installation_id')).equals(id)).toBe(true)
      expect(lstatSync(inHome(h, 'installation_id')).ino).toBe(ino)
    }
  })

  it('a home that has none gets none from outside, and nothing opens its own', () => {
    seen.account = account
    const before = tree(account)
    for (const [name, login] of [['home', auth], ['stub', null]] as const) {
      let home = ''
      const pass = () => {
        const h = openHome(home, login, account)
        link(h)
        clear(h)
        setRunning(h, { pid: 4242, start: 'x', root: '/r' })
        running(h)
        clear(h)
        unlinkAuth(h)
      }
      const without = watched(() => { home = makeHome(join(dir, name), account); pass() })
      expect(names(home)).toEqual([HOME_MARK])
      const own = join(home, 'installation_id')
      writeFileSync(own, 'own\n')
      const with_ = watched(pass)
      expect([...without, ...with_].flat().filter((text) => text.startsWith(join(account, '.codex')))).toEqual([])
      const calls = with_.filter((call) => call.includes(own)).map(([call]) => call)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.filter((call) => call !== 'lstatSync')).toEqual([])
    }
    expect(tree(account)).toEqual(before)
  })

  it('that is a link refuses the home (2)', () => {
    const home = makeHome(join(dir, 'home'), account)
    symlinkSync(join(account, '.codex', 'installation_id'), join(home, 'installation_id'))
    for (const login of [null, auth]) expect(refusal(() => openHome(home, login, account)).exit).toBe(2)
  })
})

describe('unlinkAuth', () => {
  it('takes the link only, and once', () => {
    const h = linked()
    writeFileSync(inHome(h, 'installation_id'), 'own\n')
    const [login, others] = [tree(store), tree(outside)]
    expect(unlinkAuth(h)).toBe('unlinked')
    expect(names(h.dir)).toEqual([HOME_MARK, 'installation_id'].sort())
    expect(tree(store)).toEqual(login)
    expect(tree(outside)).toEqual(others)
    expect(unlinkAuth(h)).toBe('absent')
    expect(tree(store)).toEqual(login)
  })

  it.each(REPLACED)("%s in its place is 'replaced' and stays", (_, put) => {
    const h = linked()
    unlinkSync(inHome(h, 'auth.json'))
    put(inHome(h, 'auth.json'))
    const before = tree()
    expect(unlinkAuth(h)).toBe('replaced')
    expect(tree()).toEqual(before)
  })

  it.each(TARGETS)("leaves the link, 'replaced', when the login was %s", (_, change) => {
    const h = linked()
    change()
    const before = tree()
    expect(unlinkAuth(h)).toBe('replaced')
    expect(tree()).toEqual(before)
  })

  it.each(HOMES)("takes nothing from a home that is now %s: 'replaced'", (_, change) => {
    const h = linked()
    change(h)
    const before = tree()
    expect(unlinkAuth(h)).toBe('replaced')
    expect(tree()).toEqual(before)
  })

  it("is 'replaced' on a stub home that holds an auth.json, and 'absent' on one that holds none", () => {
    const h = opened(null)
    expect(unlinkAuth(h)).toBe('absent')
    for (const [, put] of REPLACED.filter(([what]) => !what.startsWith('a folder'))) {
      put(inHome(h, 'auth.json'))
      const before = tree()
      expect(unlinkAuth(h)).toBe('replaced')
      expect(tree()).toEqual(before)
      unlinkSync(inHome(h, 'auth.json'))
    }
    symlinkSync(auth, inHome(h, 'auth.json'))
    expect(unlinkAuth(h)).toBe('replaced')
  })

  it('proves the link right before it takes it, by lstat and readlink', () => {
    const h = linked()
    const at = inHome(h, 'auth.json')
    const calls = watched(() => expect(unlinkAuth(h)).toBe('unlinked'))
    expect(calls.slice(-3)).toEqual([['lstatSync', at], ['readlinkSync', at], ['unlinkSync', at]])
    expect(calls.filter(([name]) => /^(unlink|rm|rename|write|copy|cp|truncate)/.test(name!))).toEqual([['unlinkSync', at]])
  })

  it('sees a link that another process replaced by a file while it looked', () => {
    // The swap falls on each call it makes, one after another, but the removal itself.
    const h = linked()
    const at = inHome(h, 'auth.json')
    const total = watched(() => expect(unlinkAuth(h)).toBe('unlinked')).length
    expect(total).toBeGreaterThan(3)
    for (let turn = 1; turn < total; turn++) {
      symlinkSync(auth, at)
      let calls = 0
      seen.before = () => {
        if (++calls !== turn) return
        writeFileSync(join(dir, 'fresh'), LOGIN)
        renameSync(join(dir, 'fresh'), at)
      }
      let answer: string
      try {
        answer = unlinkAuth(h)
      } catch {
        answer = 'stopped'
      }
      seen.before = null
      expect(answer, `swapped at call ${turn}`).not.toBe('unlinked')
      expect(lstatSync(at).isFile()).toBe(true)
      expect(readFileSync(at, 'utf8')).toBe(LOGIN)
      unlinkSync(at)
    }
    expect(readFileSync(auth, 'utf8')).toBe(LOGIN)
  })

  it("a target rewritten by someone else's refresh is still its target", () => {
    const h = linked()
    const before = lstatSync(auth).ino
    writeFileSync(join(store, '.auth-new'), '{"dummy":"refreshed"}\n', { mode: 0o600 })
    renameSync(join(store, '.auth-new'), auth)
    expect(lstatSync(auth).ino).not.toBe(before)
    const login = tree(store)
    link(h)
    clear(h)
    expect(readlinkSync(inHome(h, 'auth.json'))).toBe(auth)
    expect(unlinkAuth(h)).toBe('unlinked')
    expect(tree(store)).toEqual(login)
  })
})

describe('linked', () => {
  it("is so with the link to its login, and in a stub's home with none", () => {
    const h = opened()
    expect(isLinked(h)).toBe(false)
    link(h)
    expect(isLinked(h)).toBe(true)
    // What the link leads to is another's to say.
    unlinkSync(auth)
    expect(isLinked(h)).toBe(true)
    const stub = opened(null, 'stub')
    expect(isLinked(stub)).toBe(true)
  })

  it.each(REPLACED)('is not so with %s there', (_, put) => {
    const h = opened()
    put(inHome(h, 'auth.json'))
    expect(isLinked(h)).toBe(false)
  })

  it.each<[string, (h: EvalHome) => void]>([['cannot be entered', (h) => chmodSync(h.dir, 0o000)], ['is a file', (h) => { rmSync(h.dir, { recursive: true }); writeFileSync(h.dir, '') }]])(
    'is not so in a home that %s, whatever is there: it cannot be looked at', (_, change) => {
      for (const h of [linked(), opened(null, 'stub')]) {
        change(h)
        expect(isLinked(h)).toBe(false)
      }
    })
})

describe('the login', () => {
  it('is never opened by anything here: it is looked at by stat and access, and named in a link', () => {
    const calls = watched(() => {
      const h = opened()
      for (let i = 0; i < 2; i++) link(h)
      clear(h)
      setRunning(h, { pid: 4242, start: 'x', root: '/r' })
      running(h)
      beside(h)
      unlinkAuth(h)
    })
    expect(new Set(calls.filter((call) => call.includes(auth)).map(([name]) => name))).toEqual(new Set(['lstatSync', 'accessSync', 'realpathSync.native', 'symlinkSync']))
    // Through the link too.
    const at = join(homes, names(homes)[0]!, 'auth.json')
    expect(new Set(calls.filter((call) => call.includes(at)).map(([name]) => name))).toEqual(new Set(['lstatSync', 'readlinkSync', 'symlinkSync', 'unlinkSync']))
  })
})

describe('beside', () => {
  it('counts names beside the target, opens none', () => {
    const h = linked()
    for (const name of ['.auth-', '.auth-Zz9', 'x.auth-1', '.authx', 'auth.json.lock.old', 'auth.lock']) writeFileSync(join(store, name), '')
    mkdirSync(join(store, '.auth-folder'))
    writeFileSync(inHome(h, '.auth-in-the-home'), '')
    let found: string[] = []
    const calls = watched(() => { found = beside(h) })
    expect(found).toEqual(['.auth-', '.auth-Zz9', '.auth-folder', '.auth-old', 'auth.json.lock'])
    expect(calls).toEqual([['readdirSync', store]])
  })

  it('counts none for a stub', () => {
    expect(watched(() => expect(beside(opened(null))).toEqual([])).filter((call) => call.includes(store))).toEqual([])
  })
})

describe('newTemps', () => {
  it('a new .auth-* is new, one there before is not, a lock never', () => {
    expect(newTemps([], [])).toEqual([])
    expect(newTemps(['.auth-old'], ['.auth-old'])).toEqual([])
    expect(newTemps(['.auth-old'], ['.auth-a', '.auth-old', '.auth-z', 'auth.json.lock'])).toEqual(['.auth-a', '.auth-z'])
    // One that went is nothing new.
    expect(newTemps(['.auth-old', 'auth.json.lock'], [])).toEqual([])
  })
})

describe('the running record', () => {
  const R: Running = { pid: 4242, start: 'Mon Nov 30 10:00:00 2026', root: '/private/tmp/work/1' }

  it('is none in a new home, is kept as given, and goes', () => {
    const h = linked()
    expect(running(h)).toBeNull()
    setRunning(h, R)
    expect(running(h)).toEqual(R)
    expect(running(openHome(h.dir, auth, account))).toEqual(R)
    setRunning(h, { ...R, pid: 4243 })
    expect(running(h)).toEqual({ ...R, pid: 4243 })
    setRunning(h, null)
    expect(running(h)).toBeNull()
    // Nothing of that run is left for the next to read.
    expect(readFileSync(inHome(h, HOME_MARK), 'utf8')).not.toMatch(/424|work/)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
  })

  it('is kept through clear', () => {
    const h = linked()
    setRunning(h, R)
    clear(h)
    expect(running(h)).toEqual(R)
  })

  it.each([
    ['empty', ''], ['half a line', `{"running":{"pid":4242,"start":"Mon`], ['not JSON', 'running\n'], ['null', 'null\n'], ['a list', '[]\n'],
    ['a number', '1\n'], ['an object with no record', '{}\n'], ['a record of text', '{"running":"4242"}\n'], ['a record with nothing in it', '{"running":{}}\n'],
    ['a record with no pid', '{"running":{"start":"x","root":"/r"}}\n'], ['a record with no start', '{"running":{"pid":4242,"root":"/r"}}\n'],
    ['a record with no root', '{"running":{"pid":4242,"start":"x"}}\n'], ['a pid of text', '{"running":{"pid":"4242","start":"x","root":"/r"}}\n'],
    // Each of these names a group, every process, or none, to whoever acts on it.
    ['pid 0', '{"running":{"pid":0,"start":"x","root":"/r"}}\n'], ['a pid below 0', '{"running":{"pid":-1,"start":"x","root":"/r"}}\n'],
    ['half a pid', '{"running":{"pid":1.5,"start":"x","root":"/r"}}\n'],
  ])('reads null when the mark is torn: %s', (_, text) => {
    const h = linked()
    setRunning(h, R)
    writeFileSync(inHome(h, HOME_MARK), text)
    expect(running(h)).toBeNull()
    // Nothing says whose home it is: it opens no more, and nothing in it is taken or cleared.
    expect(refusal(() => openHome(h.dir, auth, account)).exit).toBe(2)
    expect(refusal(() => clear(h)).exit).toBe(6)
    expect(unlinkAuth(h)).toBe('replaced')
  })

  it('is written whole beside the mark and renamed, so a write that fails leaves the one before', () => {
    const h = linked()
    setRunning(h, R)
    const before = readFileSync(inHome(h, HOME_MARK), 'utf8')
    const fd = openSync(inHome(h, HOME_MARK), 'r')
    seen.before = (name) => { if (/^rename/.test(name)) throw new Error('a full disk') }
    expect(() => setRunning(h, null)).toThrow('a full disk')
    seen.before = null
    expect(readFileSync(inHome(h, HOME_MARK), 'utf8')).toBe(before)
    setRunning(h, null)
    expect(readFileSync(fd, 'utf8'), 'the file that was there').toBe(before)
    closeSync(fd)
    expect(mode(inHome(h, HOME_MARK))).toBe('600')
    // What the failed one left is no one's, and goes with the rest.
    clear(h)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
  })

  it('is a JSON line of at most 4 KiB', () => {
    const h = linked()
    setRunning(h, R)
    expect(readFileSync(inHome(h, HOME_MARK), 'utf8')).toMatch(/^\{[^\n]*\}\n$/)
    expect(() => setRunning(h, { ...R, root: `/${'é'.repeat(2048)}` })).toThrow('4 KiB')
    expect(running(h)).toEqual(R)
    const long = { ...R, root: `/${'r'.repeat(3900)}` }
    setRunning(h, long)
    expect(running(h)).toEqual(long)
  })

  it('is neither read nor written through a link at the mark', () => {
    const h = linked()
    setRunning(h, R)
    renameSync(inHome(h, HOME_MARK), join(outside, 'mark'))
    symlinkSync(join(outside, 'mark'), inHome(h, HOME_MARK))
    for (const call of [() => running(h), () => setRunning(h, { ...R, pid: 4243 })]) expect(refusal(call).exit).toBe(6)
  })

  it('is never written through a link put there right before', () => {
    const h = linked()
    setRunning(h, R)
    const before = tree(outside)
    const calls: (() => unknown)[] = [() => setRunning(h, null), () => makeHome(join(homes, 'new'), account)]
    for (const call of calls) {
      seen.before = (name, path) => { if (/^(write|open)/.test(name)) symlinkSync(join(outside, 'kept'), path) }
      expect(call).toThrow('EEXIST')
      seen.before = null
    }
    expect(tree(outside)).toEqual(before)
    expect(running(h)).toEqual(R)
  })

  it('tells the agent, who may list its home, nothing of what it is for', () => {
    const h = opened(null)
    takeHome(h, null)
    setRunning(h, R)
    const mark = readFileSync(inHome(h, HOME_MARK), 'utf8')
    expect(mark).toContain(R.root)
    for (const text of [HOME_MARK, mark]) expect(text).not.toMatch(/eval|dial|skill|scenario|fake|stub|test/i)
  })
})

describe('a home that was staged', () => {
  const SKILL = '---\nname: dial\n---\n'

  /** A home as a stage leaves it, and as it says so. */
  function stagedHome(login: string | null = auth): EvalHome {
    const h = opened(login)
    link(h)
    for (const [name, text] of [['config.toml', 'model = "x"\n'], ['hooks.json', '{}\n'], ['skills/dial/SKILL.md', SKILL]] as const) {
      mkdirSync(dirname(inHome(h, name)), { recursive: true })
      writeFileSync(inHome(h, name), text)
    }
    linkSessions(h)
    tellStaged(h, homeFiles(h.dir))
    return h
  }

  it.each<[string, (h: EvalHome) => void, string]>([
    ['a name nobody staged', (h) => writeFileSync(inHome(h, 'x.db'), ''), '"x.db" in the home is not the runner\'s'],
    ['another hooks.json', (h) => writeFileSync(inHome(h, 'hooks.json'), '{"hooks":{}}\n'), 'hooks.json · changed'],
    ['no hooks.json', (h) => unlinkSync(inHome(h, 'hooks.json')), 'hooks.json · removed'],
    ['another dial skill', (h) => writeFileSync(inHome(h, 'skills/dial/SKILL.md'), `${SKILL}more\n`), 'the dial skill · changed'],
    ['another skill', (h) => mkdirSync(inHome(h, 'skills/more')), 'a skill · added'],
    ['another setting', (h) => writeFileSync(inHome(h, 'config.toml'), 'model = "y"\n'), 'config.toml · changed'],
    ['a marketplace', (h) => writeFileSync(inHome(h, 'config.toml'), '[marketplaces.a]\n'), 'config.toml has a marketplace'],
  ])('is not cleared (6), and is retired, where something came since: %s', (_, change, message) => {
    for (const h of [stagedHome(), stagedHome(null)]) {
      change(h)
      const { [HOME_MARK]: mark, ...before } = tree(h.dir)
      expect(() => clear(h)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message }))
      const { [HOME_MARK]: after, ...now } = tree(h.dir)
      expect(now).toEqual(before)
      expect([after === mark, isRetired(h)]).toEqual([false, true])
      rmSync(h.dir, { recursive: true })
    }
  })

  it('is cleared of what a run of Codex leaves, and then of anything: it is staged no more', () => {
    const h = stagedHome()
    for (const name of ['state_5.sqlite', 'state_5.sqlite-wal', 'installation_id', '.sandbox_migration']) writeFileSync(inHome(h, name), 'x')
    for (const name of ['tmp/arg0-macos/x', 'threads/2026/11/30', 'skills/.system/a']) mkdirSync(inHome(h, name), { recursive: true })
    clear(h)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json', 'installation_id', 'sessions'].sort())
    writeFileSync(inHome(h, 'x.db'), '')
    clear(h)
    expect(existsSync(inHome(h, 'x.db'))).toBe(false)
  })

  it("is asked of the home it was told of, and of no other", () => {
    const [h, other] = [stagedHome(), opened(auth, 'other')]
    for (const one of [h, other]) writeFileSync(inHome(one, 'x.db'), '')
    clear(other)
    expect(() => clear(h)).toThrow('x.db')
  })
})

describe('retire', () => {
  const R: Running = { pid: 4242, start: 'Sat Nov 28 10:00:00 2026', root: '/r' }

  it.each([['a login', () => linked()], ['a stub', () => opened(null)]] as const)('writes the mark of a home of %s so that no pass opens it, and nothing else', (_, home) => {
    const h = home()
    setRunning(h, R)
    takeHome(h, null)
    writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
    const { [HOME_MARK]: mark, ...before } = tree(h.dir)
    expect([retire(h), isRetired(h)]).toEqual([true, true])
    const { [HOME_MARK]: after, ...now } = tree(h.dir)
    expect([now, after === mark, mode(inHome(h, HOME_MARK))]).toEqual([before, false, '600'])
    expect([ownerOf(h), running(h)]).toEqual([null, null])
    expect(refusal(() => openHome(h.dir, h.auth, account)).message).toBe('the .home-mark in the home is not its own')
    for (const call of [link, linkSessions, clear, leaveHome, (one: EvalHome) => takeHome(one, null), (one: EvalHome) => setRunning(one, R)]) {
      expect(refusal(() => call(h))).toEqual({ exit: 6, message: 'the .home-mark in the home is not its own' })
    }
    expect(unlinkAuth(h)).toBe('replaced')
    // Once is enough.
    const twice = tree()
    expect(retire(h)).toBe(true)
    expect(tree()).toEqual(twice)
  })

  it.each<[string, (h: EvalHome) => void]>([
    ['others may enter', (h) => chmodSync(h.dir, 0o755)], ['whose sessions is a folder', (h) => mkdirSync(inHome(h, 'sessions'))],
    ['whose auth.json is a file', (h) => { unlinkSync(inHome(h, 'auth.json')); writeFileSync(inHome(h, 'auth.json'), LOGIN) }],
  ])('is of a home %s too', (_, change) => {
    const h = linked()
    change(h)
    expect([retire(h), isRetired(h)]).toEqual([true, true])
  })

  it('says so when it cannot', () => {
    const h = linked()
    chmodSync(h.dir, 0o500)
    expect([retire(h), isRetired(h)]).toEqual([false, false])
    chmodSync(h.dir, 0o700)
    expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
  })

  it.each([0, process.ppid])("is not written where the home is another pass's", (pid) => {
    const h = linked()
    takeHome(h, null)
    const mark = inHome(h, HOME_MARK)
    writeFileSync(mark, `${JSON.stringify({ ...JSON.parse(readFileSync(mark, 'utf8')), owner: { pid, start: 'then' } })}\n`)
    const before = tree()
    expect([retire(h), isRetired(h)]).toEqual([false, false])
    expect(tree()).toEqual(before)
  })
})

describe('a mark', () => {
  const R: Running = { pid: 4242, start: 'Sat Nov 28 10:00:00 2026', root: '/r' }

  it.each(HOMES)('is written in no home that is now %s (6)', (_, change) => {
    const h = linked()
    change(h)
    for (const call of [() => setRunning(h, R), () => setRunning(h, null), () => leaveHome(h), () => takeHome(h, null)]) expect(refusal(call).exit).toBe(6)
  })

  it.each(HOMES.filter(([name]) => name !== 'a folder others may enter'))('that retires a home is written in none that is now %s', (_, change) => {
    const h = linked()
    change(h)
    const before = tree()
    retire(h)
    expect(tree()).toEqual(before)
  })

  it('of another home, which is at its path by a link, stays', () => {
    const [h, other] = [linked(), opened(null, 'other')]
    renameSync(h.dir, join(dir, 'moved'))
    symlinkSync(other.dir, h.dir)
    const before = tree()
    expect(() => setRunning(h, R)).toThrow()
    retire(h)
    expect(tree()).toEqual(before)
    expect(openHome(other.dir, null, account)).toEqual(other)
  })

  it('makes no home of a folder that is at its path by now', () => {
    const h = linked()
    rmSync(h.dir, { recursive: true })
    mkdirSync(h.dir, { mode: 0o700 })
    writeFileSync(inHome(h, 'somebody\'s'), 'x')
    for (const call of [() => setRunning(h, null), () => leaveHome(h), () => takeHome(h, null), () => retire(h), () => clear(h)]) {
      try { call() } catch { /* Refused. */ }
      expect(names(h.dir)).toEqual(['somebody\'s'])
    }
    expect(refusal(() => openHome(h.dir, auth, account)).exit).toBe(2)
  })
})

describe('the pass a home is of', () => {
  const BEFORE = 'Sat Nov 28 10:00:00 2026'
  const R: Running = { pid: 4242, start: BEFORE, root: '/private/tmp/work/1' }
  const own = (login = true): Owner => ({ pid: process.pid, start: psOf(process.pid)!.start, temps: login ? ['.auth-old'] : [] })
  /** Another process of this user's that lives: the one that started this one. */
  const other = (): Owner => ({ pid: process.ppid, start: psOf(process.ppid)!.start, temps: [] })
  /** As if that pass had taken it. */
  function given(h: EvalHome, owner: unknown): void {
    const mark = inHome(h, HOME_MARK)
    writeFileSync(mark, `${JSON.stringify({ ...JSON.parse(readFileSync(mark, 'utf8')), owner })}\n`)
  }

  it('is none in a new home, is this process once it is taken, and none once it is left', () => {
    for (const h of [linked(), opened(null, 'stub')]) {
      const before = names(h.dir)
      expect(ownerOf(h)).toBeNull()
      takeHome(h, null)
      expect(ownerOf(h)).toEqual(own(h.auth !== null))
      expect(ownerOf(openHome(h.dir, h.auth, account))).toEqual(own(h.auth !== null))
      leaveHome(h)
      expect(ownerOf(h)).toBeNull()
      expect(names(h.dir), 'it leaves nothing of its own').toEqual(before)
      expect(mode(inHome(h, HOME_MARK))).toBe('600')
    }
  })

  it('has the .auth-* that were beside the login when it began, by their names, and what else is there is none', () => {
    for (const name of ['.auth-Zz9', 'x.auth-1', 'auth.json.lock.old']) writeFileSync(join(store, name), '')
    const h = linked()
    takeHome(h, null)
    writeFileSync(join(store, '.auth-later'), '')
    expect(ownerOf(h)!.temps).toEqual(['.auth-Zz9', '.auth-old'])
    // One that no pass could have written has none.
    for (const temps of [undefined, null, 'x', {}, [1, '.auth-a', null]]) {
      given(h, { ...own(), temps })
      expect(ownerOf(h)!.temps).toEqual(Array.isArray(temps) ? ['.auth-a'] : [])
    }
  })

  it('and the running record are each kept through the other', () => {
    const h = linked()
    setRunning(h, R)
    takeHome(h, null)
    expect([ownerOf(h), running(h)]).toEqual([own(), R])
    setRunning(h, null)
    expect([ownerOf(h), running(h)]).toEqual([own(), null])
    setRunning(h, R)
    leaveHome(h)
    expect([ownerOf(h), running(h)]).toEqual([null, R])
  })

  /** Whose a home may be that is not this process's. */
  const OWNERS: [string, () => Owner][] = [
    ['one that goes on', other],
    ['one that was ended', () => ({ ...other(), start: BEFORE })],
    ['one that had the pid of this one before it', () => ({ ...own(), start: BEFORE })],
  ]
  const CALLS: [string, (h: EvalHome) => unknown][] = [
    ['link', link], ['linkSessions', linkSessions], ['clear', clear], ['unlinkAuth', unlinkAuth], ['setRunning', (h) => setRunning(h, R)], ['leaveHome', leaveHome],
  ]

  describe.each([['a login', () => linked()], ['a stub', () => opened(null)]] as const)('of %s', (_, home) => {
    it.each(OWNERS.flatMap(([whose, owner]) => CALLS.map(([name, call]) => [name, whose, owner, call] as const)))('%s touches nothing that is another pass\'s (6): %s', (__, ___, owner, call) => {
      const h = home()
      writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
      given(h, owner())
      expect(refusal(() => call(h))).toEqual({ exit: 6, message: `another pass has the home · pid ${owner().pid}` })
      // The control: it is nobody's, and it is this one's.
      for (const its of [null, own()]) {
        given(h, its)
        call(h)
      }
    })

    it.each<[string, unknown]>([
      ['text', 'x'], ['a list', []], ['an object with nothing in it', {}], ['one with no start', { pid: 7 }], ['one with no pid', { start: BEFORE }], ['a pid of text', { pid: '7', start: BEFORE }],
      ['a pid that is a group', { pid: -7, start: BEFORE }], ['pid 0', { pid: 0, start: BEFORE }], ['half a pid', { pid: 7.5, start: BEFORE }], ['an empty start', { pid: 7, start: '' }],
    ])('whose it is that is %s is nobody this one knows: nothing is touched (6)', (__, owner) => {
      const h = home()
      given(h, owner)
      for (const [, call] of [...CALLS, ['ownerOf', ownerOf], ['takeHome', (one: EvalHome) => takeHome(one, null)]] as typeof CALLS) {
        expect(refusal(() => call(h))).toEqual({ exit: 6, message: 'whose pass the home is of cannot be told' })
      }
    })

    it.each<[string, () => Running]>([
      ['runs', () => ({ ...R, ...other() })], ['may run, as its start was never read', () => ({ ...R, start: '' })],
    ])('a Codex in the record that %s is in what this pass has: nothing is linked, cleared, unlinked or left (6)', (__, run) => {
      const h = home()
      takeHome(h, null)
      setRunning(h, run())
      writeFileSync(inHome(h, 'history.jsonl'), 'of a run\n')
      for (const [, call] of CALLS.filter(([name]) => name !== 'setRunning')) expect(refusal(() => call(h))).toEqual({ exit: 6, message: `Codex still runs · pid ${run().pid}` })
      // Its pass writes it anew, and takes it out.
      setRunning(h, null)
      clear(h)
      expect(existsSync(inHome(h, 'history.jsonl'))).toBe(false)
    })
  })

  describe('is taken', () => {
    const NEXT = `${HOME_MARK}.next`

    it('by a file that is made where there is none, and renamed: no mark is written over', () => {
      const h = linked()
      const { ino } = lstatSync(inHome(h, HOME_MARK))
      const calls = watched(() => takeHome(h, null)).filter(([name]) => /^(open|write|rename|copy|cp|link|symlink)/.test(name!))
      expect(calls.map(([name, ...texts]) => [name, ...texts.filter((text) => !text.includes('\n'))])).toEqual([
        ['openSync', inHome(h, NEXT), 'wx'], ['writeFileSync'], ['renameSync', inHome(h, NEXT), inHome(h, HOME_MARK)],
      ])
      expect(lstatSync(inHome(h, HOME_MARK)).ino).not.toBe(ino)
      expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
    })

    it('from a pass that was looked at: as it is then, and no other', () => {
      const h = linked()
      const ended = { ...other(), start: BEFORE }
      given(h, ended)
      expect(refusal(() => takeHome(h, null)).exit).toBe(6)
      expect(refusal(() => takeHome(h, { ...ended, start: `${BEFORE}x` })).exit).toBe(6)
      takeHome(h, ended)
      expect(ownerOf(h)).toEqual(own())
      expect(refusal(() => takeHome(h, null)).exit).toBe(6)
      expect(refusal(() => takeHome(h, ended)).exit).toBe(6)
    })

    // On each call the first makes, another takes it in between: one of the two has it, and the other is told.
    it('by one of two that begin at once, whenever the second comes', () => {
      const ended = { ...other(), start: BEFORE }
      const h = linked()
      const free = (): void => {
        rmSync(inHome(h, NEXT), { force: true })
        given(h, ended)
      }
      free()
      const total = watched(() => takeHome(h, ended)).length
      expect(total).toBeGreaterThan(5)
      for (let turn = 1; turn <= total; turn++) {
        free()
        let calls = 0
        let second: unknown = 'it did not come'
        seen.before = () => {
          if (++calls !== turn) return
          try {
            takeHome(h, ended)
            second = null
          } catch (error) {
            second = error
          }
        }
        let first: unknown = null
        try {
          takeHome(h, ended)
        } catch (error) {
          first = error
        }
        seen.before = null
        const [refused] = [first, second].filter((error) => error !== null)
        expect([first, second].filter((error) => error === null), `it came at call ${turn}`).toHaveLength(1)
        expect(refused).toMatchObject({ name: 'Refused', exit: 6 })
        expect(ownerOf(h)).toEqual(own())
        expect(names(h.dir)).toEqual([HOME_MARK, 'auth.json'].sort())
      }
    })

    it('by nobody while another begins, which the message names the file of', () => {
      const h = linked()
      writeFileSync(inHome(h, NEXT), '')
      expect(refusal(() => takeHome(h, null))).toEqual({ exit: 6, message: `another pass begins in the home (${NEXT})` })
    })

    it('whole or not at all: a write that fails leaves the mark, and nothing beside it', () => {
      const h = linked()
      for (const fails of [/^write/, /^rename/]) {
        const before = readFileSync(inHome(h, HOME_MARK), 'utf8')
        seen.before = (name) => { if (fails.test(name)) throw new Error('a full disk') }
        expect(() => takeHome(h, null)).toThrow('a full disk')
        seen.before = null
        expect([readFileSync(inHome(h, HOME_MARK), 'utf8'), names(h.dir)]).toEqual([before, [HOME_MARK, 'auth.json'].sort()])
      }
    })

    it.each(HOMES)('in no home that is now %s (6)', (_, change) => {
      const h = opened()
      change(h)
      expect(refusal(() => takeHome(h, null)).exit).toBe(6)
    })

    it('nor is one left that has nobody who could be asked for it', () => {
      const h = linked()
      takeHome(h, null)
      writeFileSync(inHome(h, HOME_MARK), '{}\n')
      expect(refusal(() => leaveHome(h)).exit).toBe(6)
    })
  })
})
