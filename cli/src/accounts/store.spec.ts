import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { harnessRoot } from '../config/harnessHome.js'
import { ADDING } from '../lib/addingAccount.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { answeredAt, LOOK_MS } from './answered.js'
import { NAME_MAX, SHARED_MAX } from './shared.js'
import { createAccountStore, readAccountFolder, readAccountKeys, readFormerCodexHomes, type AccountStore, type NewEvent } from './store.js'
import type { AccountEngine, Batch, Cooldown, Heard, SharedAccount, Stop, SwitchRecord, UsageWindow } from './types.js'

/** A folder on a volume that does not answer: a look at it ends when [answer] is called. */
const silent = vi.hoisted(() => ({ folder: '', looks: 0, answer: () => {} }))
/** A folder whose flush fails, as on some network drives. */
const unflushed = vi.hoisted(() => ({ folder: '' }))
/** How often the second file was written. */
const writes = vi.hoisted(() => ({ ofState: 0 }))
/** A file that can't be removed, as one Windows holds past every try. */
const held = vi.hoisted(() => ({ file: '' }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual,
    unlink: (async (path: string) => {
      if (path === held.file) throw Object.assign(new Error('EPERM: fixture'), { code: 'EPERM' })
      return actual.unlink(path)
    }) as typeof actual.unlink,
    stat: (async (path: string, ...how: []) => {
      if (path === silent.folder) {
        silent.looks++
        await new Promise<void>((resolve) => { silent.answer = resolve })
      }
      return actual.stat(path, ...how)
    }) as typeof actual.stat,
    open: (async (path: string, ...how: [string, number?]) => {
      if (path === unflushed.folder) throw Object.assign(new Error('EINVAL: fixture'), { code: 'EINVAL' })
      if (String(path).includes('accounts-state.json')) writes.ofState++
      return actual.open(path, ...how)
    }) as typeof actual.open,
  }
})

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const NOW = 1_790_000_000_000
// Keys whose own order is not the order the accounts are added in, so a tie settled by the key is seen.
const W = 'd'.repeat(16), X = 'b'.repeat(16), Y = 'a'.repeat(16), Z = 'c'.repeat(16)
const keyOf = (i: number) => i.toString(16).padStart(16, '0')

let root = '', home = '', data = '', now = NOW
let environment: NodeJS.ProcessEnv = {}
const env = vi.fn(async () => environment)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-')))
  home = join(root, 'home'); data = join(root, 'data')
  mkdirSync(home); mkdirSync(data, { mode: 0o700 })
  now = NOW
  environment = {}
})
afterEach(async () => {
  vi.useRealTimers()
  silent.answer()
  await everyDiskAnswered()
  silent.folder = ''; silent.looks = 0; silent.answer = () => {}; unflushed.folder = ''; held.file = ''
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { recursive: true, force: true })
})

/** Two questions fit at a time (answered.ts), so two that are under way together say that no other is. One left without
 *  an answer would take its place from the next test's, and two would refuse them all (#6308). */
async function everyDiskAnswered(): Promise<void> {
  await vi.waitFor(async () => {
    let asked = 0, go = (): void => {}
    const both = new Promise<void>((resolve) => { go = resolve })
    await Promise.all(['one', 'other'].map((name) => answeredAt(join(root, name), () => {
      if (++asked === 2) go()
      return both
    })))
  }, { timeout: 8_000 })
}

/** What can't be read now, as a folder in its place can't be, until the answer is called. */
const unreadable = (path: string): (() => void) => {
  renameSync(path, `${path}.kept`)
  mkdirSync(path)
  return () => { rmSync(path, { recursive: true }); renameSync(`${path}.kept`, path) }
}
/** A folder there is. */
const folder = (name: string): string => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
const link = async (engine: AccountEngine, path: string): Promise<void> => {
  await (engine === 'claude' ? linkClaudeProfile(path) : linkCodexProfile(path))
}

const opened = (): AccountStore => createAccountStore(data, { now: () => now, home, env })
/** The store as it starts, with [names] linked before: their folders, by name. */
async function started(...names: string[]): Promise<AccountStore> {
  for (const name of names) await link('claude', folder(name))
  const store = opened()
  await store.look()
  return store
}
const id = (store: AccountStore, name: string, engine: AccountEngine = 'claude'): string =>
  store.list(engine).find((account) => account.home !== null && basename(account.home) === name)!.id
const defaultId = (engine: AccountEngine = 'claude') => profileId(engine, 'default')

const names = (store: AccountStore, engine: AccountEngine = 'claude') =>
  store.list(engine).map((account) => account.home === null ? 'default' : basename(account.home))
/** Each row as a person sees it: the folder, its name and its number. */
const rows = (store: AccountStore, engine: AccountEngine = 'claude') =>
  store.list(engine).map(({ home: at, name, number }) => [at === null ? 'default' : basename(at), name, number])
const file = (name = 'accounts.json') => join(data, name)
/** What a change wrote, by the file it is now: a write makes a new one. */
const written = (name?: string) => existsSync(file(name)) ? `${statSync(file(name)).ino} ${readFileSync(file(name), 'utf8')}` : null

const record = (key: string, over: Partial<SharedAccount> = {}): SharedAccount => ({
  engine: 'claude', key, place: { value: 100, at: 0 }, number: { value: 1, at: 100 }, ...over,
})
const cooldown = (key: string, over: Partial<Cooldown> = {}): Cooldown => ({
  engine: 'claude', key, window: 'five_hour', until: NOW + HOUR, hitAt: NOW, ...over,
})

describe('the folders', () => {
  it('lists System default alone before any is linked', async () => {
    const store = await started()
    for (const engine of ['claude', 'codex'] as const) {
      expect(store.list(engine)).toEqual([
        { id: defaultId(engine), engine, home: null, name: null, made: false, key: null, number: null },
      ])
      expect(store.picked(engine).account).toEqual(store.list(engine)[0])
    }
    expect(written()).toBeNull()
  })

  it('asks the shell for nothing while no folder is linked, and for where System default is once one is', async () => {
    env.mockClear()
    const store = await started()
    expect(env).not.toHaveBeenCalled()
    await link('claude', folder('a'))
    await store.look()
    expect(env).toHaveBeenCalledTimes(1)
  })

  it('lists those linked before this release after it, in the order they were linked, each under its engine', async () => {
    await link('codex', folder('x'))
    const store = await started('b', 'a')
    expect(rows(store)).toEqual([['default', null, null], ['b', null, 1], ['a', null, 2]])
    expect(rows(store, 'codex')).toEqual([['default', null, null], ['x', null, 1]])
    expect(store.list('claude')[1]).toEqual({
      id: profileId('claude', join(home, 'b')), engine: 'claude', home: join(home, 'b'),
      name: null, made: false, key: null, number: 1,
    })
    expect(id(store, 'x', 'codex')).toBe(profileId('codex', join(home, 'x')))
  })

  it('says which ones Harness made: those under its own folder for the engine', async () => {
    const made = async (engine: AccountEngine) => {
      const path = join(harnessRoot('data', home), `${engine}-profiles`, 'acct1')
      mkdirSync(path, { recursive: true })
      await link(engine, path)
    }
    await made('claude'); await made('codex')
    // One of the person's own, though the link to it is in Harness's folder.
    const linked = join(harnessRoot('data', home), 'claude-profiles', 'mine')
    symlinkSync(folder('mine'), linked, 'junction')
    await link('claude', linked)
    const store = await started('a')
    expect(store.list('claude').map((account) => account.made)).toEqual([false, true, false, false])
    expect(store.list('codex').map((account) => account.made)).toEqual([false, true])
  })

  it('two paths to one folder are one account, by the path linked first', async () => {
    symlinkSync(folder('a'), join(home, 'link'), 'junction')
    await link('claude', join(home, 'link'))
    const store = await started('a')
    expect(names(store)).toEqual(['default', 'link'])
    await store.remove(id(store, 'link'))
    await store.look()
    expect(names(store)).toEqual(['default'])
  })

  it('another letter case is the same folder, where the file system says so', async () => {
    const other = join(home, 'WORK')
    folder('work')
    const ignored = existsSync(other)
    if (!ignored) mkdirSync(other)
    await link('claude', join(home, 'work'))
    await link('claude', other)
    const store = await started()
    expect(names(store)).toEqual(ignored ? ['default', 'work'] : ['default', 'work', 'WORK'])
  })

  it.runIf(process.platform === 'win32')('another case of the drive letter is the same folder', async () => {
    const path = folder('a')
    await link('claude', path[0].toLowerCase() + path.slice(1))
    await link('claude', path[0].toUpperCase() + path.slice(1))
    expect(names(await started())).toEqual(['default', 'a'])
  })

  it("a linked folder that is System default's own is System default", async () => {
    await link('claude', folder('.claude'))
    await link('codex', folder('.codex'))
    symlinkSync(join(home, '.codex'), join(home, 'same'), 'junction')
    await link('codex', join(home, 'same'))
    const store = await started()
    expect([names(store), names(store, 'codex')]).toEqual([['default'], ['default']])

    environment = { CLAUDE_CONFIG_DIR: folder('mine'), CODEX_HOME: folder('mine') }
    await link('claude', join(home, 'mine')); await link('codex', join(home, 'mine'))
    const other = opened()
    await other.look()
    expect([names(other), names(other, 'codex')]).toEqual([['default', '.claude'], ['default', '.codex']])
    expect(await other.add('claude', join(home, 'mine'))).toEqual(other.list('claude')[0])
  })

  // As the folder an app of ours keeps its own agent in, which a build once put on the list (#6416).
  it.each(['claude', 'codex'] as const)("%s: a linked folder in Harness's own data is an account only among its account folders", async (engine) => {
    const profiles = `${engine}-profiles`
    const [mine, made, inner] = [folder('mine'), folder(join('.harness', profiles, '2')), folder(join('.harness', 'app', engine))]
    symlinkSync(inner, join(home, 'by-link'), 'junction')
    for (const path of [mine, made, inner, join(home, 'by-link')]) await link(engine, path)
    const before = readFileSync(engine === 'claude' ? CLAUDE_LINKED : CODEX_LINKED, 'utf8')
    const store = opened()
    await store.look()
    expect(store.list(engine).map(({ home: at }) => at)).toEqual([null, mine, made])
    // One listed by an earlier version goes from the list, and the folder and its link stay.
    expect(await store.add(engine, inner).then(({ home: at }) => at, () => 'refused')).toBe('refused')
    expect(readFileSync(engine === 'claude' ? CLAUDE_LINKED : CODEX_LINKED, 'utf8')).toBe(before)
    expect(existsSync(inner)).toBe(true)
  })

  it("a folder of Harness's that is a link, or does not answer, says nothing of the person's own", async () => {
    const disk = folder('disk')
    symlinkSync(disk, join(home, '.harness'), 'junction')
    const mine = folder(join('disk', 'claude-work'))
    await link('claude', mine)
    const store = opened()
    await store.look()
    expect(store.list('claude').map(({ home: at }) => at)).toEqual([null, mine])
    unlinkSync(join(home, '.harness'))
    const inner = folder(join('.harness', 'app', 'claude'))
    await link('claude', inner)
    silent.folder = join(home, '.harness')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const look = store.look()
    await vi.waitFor(() => expect(silent.looks).toBe(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await look
    expect(store.list('claude').map(({ home: at }) => at)).toEqual([null, mine, inner])
  })

  it('one that was in use before it was known as such leaves new agents on System default', async () => {
    const inner = folder(join('.harness', 'app', 'claude')), moved = join(root, 'as-an-earlier-version')
    // Listed while Harness's folder was a link, which says nothing of what it leads to.
    renameSync(join(home, '.harness'), moved)
    symlinkSync(moved, join(home, '.harness'), 'junction')
    await link('claude', inner)
    const store = opened()
    await store.look()
    const [, account] = store.list('claude')
    expect([account.home, await store.use('claude', account.id)]).toEqual([inner, true])
    unlinkSync(join(home, '.harness'))
    renameSync(moved, join(home, '.harness'))
    await store.look()
    expect(store.list('claude').map(({ home: at }) => at)).toEqual([null])
    expect(store.picked('claude')).toMatchObject({ account: { home: null }, there: true })
  })

  it('a path that leads to another folder now is that one, and takes no name with it', async () => {
    const store = await started('a', 'b')
    await store.rename(id(store, 'a'), 'Work')
    await store.rename(id(store, 'b'), 'Home')
    rmSync(join(home, 'b'), { recursive: true })
    symlinkSync(join(home, 'a'), join(home, 'b'), 'junction')
    await store.look()
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1]])
    // To one nobody linked: the path is the account, as it was.
    unlinkSync(join(home, 'b'))
    symlinkSync(folder('elsewhere'), join(home, 'b'), 'junction')
    await store.look()
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1], ['b', 'Home', 2]])
    expect(store.list('claude')[2]).toMatchObject({ home: join(home, 'b'), id: profileId('claude', join(home, 'elsewhere')) })
  })

  it("an account whose folder becomes System default's own is System default, and itself again after", async () => {
    const before = await started('a')
    await before.use('claude', id(before, 'a'))
    environment = { CLAUDE_CONFIG_DIR: join(home, 'a') }
    const store = opened()
    await store.look()
    expect([store.list('claude'), store.picked('claude').there]).toEqual([[store.picked('claude').account], true])
    environment = {}
    const after = opened()
    await after.look()
    expect(after.list('claude')).toEqual(before.list('claude'))
  })

  it('one that is gone still lists, with its name and number, and is as before once it is back', async () => {
    const store = await started('a')
    await store.rename(id(store, 'a'), 'Work')
    const before = store.list('claude')
    renameSync(join(home, 'a'), join(home, 'elsewhere'))
    await store.look()
    expect(store.list('claude')).toEqual(before)
    const again = opened()
    await again.look()
    expect(again.list('claude')).toEqual(before)
    renameSync(join(home, 'elsewhere'), join(home, 'a'))
    await again.look()
    expect(again.list('claude')).toEqual(before)
  })

  it('a list of linked folders that cannot be read for a moment loses nothing', async () => {
    const store = await started('a')
    await store.rename(id(store, 'a'), 'Work')
    await store.use('claude', id(store, 'a'))
    const before = store.list('claude'), list = readFileSync(CLAUDE_LINKED, 'utf8')
    rmSync(CLAUDE_LINKED)
    await store.look()
    expect(names(store)).toEqual(['default'])
    writeFileSync(CLAUDE_LINKED, list, { mode: 0o600 })
    await store.look()
    expect(store.list('claude')).toEqual(before)
    expect(store.picked('claude').account).toEqual(before[1])
  })

  it('one that does not answer is as it was, never gone: the account in use stays so, and it is not asked again until it has', async () => {
    const store = await started('a', 'b')
    await store.use('claude', id(store, 'a'))
    silent.folder = join(home, 'a')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const look = store.look()
    // The others have answered: what is left is the time of the one that does not.
    await vi.waitFor(() => expect([silent.looks, vi.getTimerCount()]).toEqual([1, 1]))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await look
    expect(store.picked('claude')).toEqual({ account: store.list('claude')[1], there: true })
    expect(await store.use('claude', id(store, 'b'))).toBe(true)
    expect(await store.use('claude', id(store, 'a'))).toBe(true)
    expect(names(store)).toEqual(['default', 'a', 'b'])
    await store.look()
    expect([silent.looks, vi.getTimerCount()]).toEqual([1, 0])
    silent.folder = ''
    silent.answer()
    await vi.waitFor(async () => {
      await store.look()
      expect(store.picked('claude').account.home).toBe(join(home, 'a'))
    })
  })

  // Another program holds the list open on Windows, or the process is out of file handles: nobody took the links away.
  it.each([['claude', CLAUDE_LINKED], ['codex', CODEX_LINKED]] as const)('of %s are as they were while their list cannot be read, and the one in use stays so', async (engine, list) => {
    await link(engine, folder('a'))
    const store = opened()
    await store.look()
    const a = id(store, 'a', engine)
    await store.use(engine, a)
    const before = store.list(engine)
    const listed = unreadable(list)
    for (const each of [store, opened()]) {
      await each.look()
      expect([each.list(engine), each.picked(engine).account.id]).toEqual([before, a])
    }
    await expect(readAccountFolder(data, a, { home, env })).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    listed()
    await store.look()
    expect(store.list(engine)).toEqual(before)
    expect(await readAccountFolder(data, a, { home, env })).toEqual({ engine, home: join(home, 'a') })
  })

  it("while System default's own does not answer, every folder is as it was, and a new one is not taken for another", async () => {
    const store = await started('a')
    const before = store.list('claude')
    await link('claude', folder('b'))
    rmSync(join(home, 'a'), { recursive: true })
    silent.folder = folder('.claude')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const look = store.look()
    await vi.waitFor(() => expect([silent.looks, vi.getTimerCount()]).toEqual([1, 1]))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await look
    expect(store.list('claude')).toEqual(before)
    await expect(store.add('claude', join(home, 'b'))).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    silent.folder = ''
    silent.answer()
    await vi.waitFor(async () => {
      await store.look()
      expect(names(store)).toEqual(['default', 'a', 'b'])
    })
    expect(await store.use('claude', id(store, 'a'))).toBe(false)
  })

  // An account that is being added is taken for one that was only once its folder says so (#6013).
  describe('being added, whose mark can not be read', () => {
    const isAdding = (store: AccountStore) => store.list('claude').slice(1).map(({ adding }) => adding === true)
    /** A folder as Harness makes one for an account. */
    const madeFolder = async (): Promise<string> => {
      const path = join(harnessRoot('data', home), 'claude-profiles', '1')
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, ADDING), '')
      await linkClaudeProfile(path)
      return path
    }
    /** What [ask] comes to when its look has seen [folder] and waits for its mark, once [then] is done. */
    async function asIts<T>(folder: string, ask: () => Promise<T>, then: () => unknown): Promise<T> {
      silent.folder = join(folder, ADDING)
      const asked = ask()
      let over = false
      const end = (): void => { over = true }
      asked.then(end, end)
      // Not by `waitFor`, which moves a fake clock on.
      while (silent.looks === 0 && !over) await new Promise((resolve) => { setImmediate(resolve) })
      // It ended without that look: what it says is why.
      if (silent.looks === 0) {
        await asked
        throw new Error('the mark was never looked at')
      }
      await then()
      silent.answer()
      return asked
    }
    /** The time a disk is waited for goes by before it answers. It is over once the folder is given up on, not after a
     *  fixed time: with the process's file threads busy it is waited for longer, and an answer then still counts (#6062). */
    async function late(folder: string, ask: () => Promise<unknown>): Promise<void> {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await asIts(folder, ask, async () => {
        let givenUp = false
        // One more question about it has its turn after this one, and is refused as this one is given up on.
        answeredAt(realpathSync(folder), async () => {}).catch(() => { givenUp = true })
        // In steps far shorter than a disk's time: what is asked next, of a disk that answers, is not given up on too.
        while (!givenUp) await vi.advanceTimersByTimeAsync(LOOK_MS / 20)
      })
    }

    it('as its folder goes just then: it is still being added', async () => {
      const store = opened(), path = await madeFolder()
      await store.add('claude', path)
      expect(isAdding(store)).toEqual([true])
      await asIts(path, () => store.look(), () => { rmSync(path, { recursive: true }) })
      expect(isAdding(store)).toEqual([true])
    })

    it('as its disk does not answer: it is still being added', async () => {
      const store = opened(), path = await madeFolder()
      await store.add('claude', path)
      await late(path, () => store.look())
      expect(isAdding(store)).toEqual([true])
    })

    it('as its disk does not answer when it was just made: it is being added', async () => {
      const store = opened(), path = await madeFolder()
      await late(path, () => store.add('claude', path))
      expect(isAdding(store)).toEqual([true])
    })

    // Windows wants a right to make a link to a file.
    it.skipIf(process.platform === 'win32')('as what is in its place leads nowhere: it is still being added', async () => {
      const store = opened(), path = await madeFolder()
      await store.add('claude', path)
      rmSync(join(path, ADDING))
      symlinkSync(ADDING, join(path, ADDING))
      await store.look()
      expect(isAdding(store)).toEqual([true])
    })

    it('and once it can: one with no mark is an account, also asked for again as its disk does not answer', async () => {
      const store = opened(), path = await madeFolder()
      await store.add('claude', path)
      rmSync(join(path, ADDING))
      await store.look()
      expect(isAdding(store)).toEqual([false])
      await late(path, () => store.add('claude', path))
      expect(isAdding(store)).toEqual([false])
    })

    it('as its disk does not answer when a look first finds it: it is an account until the mark can be read', async () => {
      const store = opened(), path = await madeFolder()
      await late(path, () => store.look())
      expect(isAdding(store)).toEqual([false])
      vi.useRealTimers()
      silent.folder = ''
      await store.look()
      expect(isAdding(store)).toEqual([true])
    })
  })

  // The ids the apps compute from a folder, with no machine id (#5962).
  it('a store names System default 94f419e212902b56 and a folder profileId(\'claude\', path)', async () => {
    const store = await started('a')
    await store.setKey(store.list('claude')[0].id, X)
    expect(store.list('claude').map((account) => account.id)).toEqual(['94f419e212902b56', profileId('claude', join(home, 'a'))])
    expect(readAccountKeys(data)).toEqual({ '94f419e212902b56': { key: X } })
  })
})

describe('the account in use', () => {
  it('is System default until one is picked, and the pick survives a restart', async () => {
    const store = await started('a', 'b')
    expect(store.picked('claude').account.home).toBeNull()
    expect(await store.use('claude', id(store, 'b'))).toBe(true)
    expect(store.picked('claude').account).toEqual(store.list('claude')[2])
    expect(store.picked('codex').account.home).toBeNull()
    expect(opened().picked('claude').account).toEqual(store.list('claude')[2])
    expect(await store.use('claude', defaultId())).toBe(true)
    expect(store.picked('claude').account.home).toBeNull()
  })

  it('whose folder is deleted stays the one in use, gone until the folder is back', async () => {
    const store = await started('a')
    await store.use('claude', id(store, 'a'))
    rmSync(join(home, 'a'), { recursive: true })
    await store.look()
    expect(store.picked('claude')).toEqual({ account: store.list('claude')[1], there: false })
    expect(names(store)).toEqual(['default', 'a'])
    folder('a')
    await store.look()
    expect(store.picked('claude')).toEqual({ account: store.list('claude')[1], there: true })
  })

  it('that is removed is System default, also once it is linked again', async () => {
    const store = await started('a')
    const a = id(store, 'a')
    await store.use('claude', a)
    await store.remove(a)
    expect(store.picked('claude').account.home).toBeNull()
    await store.add('claude', join(home, 'a'))
    expect(store.picked('claude').account.home).toBeNull()
  })

  it("is not set to one that is gone, removed, another engine's or nobody's", async () => {
    await link('codex', folder('x'))
    const store = await started('a', 'b', 'c')
    const [a, b, c, x] = [id(store, 'a'), id(store, 'b'), id(store, 'c'), id(store, 'x', 'codex')]
    await store.use('claude', a)
    await store.remove(b)
    rmSync(join(home, 'c'), { recursive: true })
    await store.look()
    const before = written()
    for (const none of [b, c, x, 'nobody']) expect(await store.use('claude', none)).toBe(false)
    expect(store.picked('claude').account.id).toBe(a)
    expect(written()).toBe(before)
  })
})

describe('System default being an added account too, said once', () => {
  it('is dismissed for that account, over a restart, and in one engine alone', async () => {
    const store = await started('a')
    await store.setKey(defaultId(), X)
    expect(store.isDismissed('claude')).toBe(false)
    await store.dismiss('claude')
    for (const each of [store, opened()]) expect([each.isDismissed('claude'), each.isDismissed('codex')]).toEqual([true, false])
  })

  it('is said again once somebody else is signed in there, and not for a sign-out between', async () => {
    const store = await started('a')
    await store.setKey(defaultId(), X)
    await store.dismiss('claude')
    await store.setKey(defaultId(), null)
    expect(store.isDismissed('claude')).toBe(false)
    await store.setKey(defaultId(), X)
    expect(store.isDismissed('claude')).toBe(true)
    await store.setKey(defaultId(), Y)
    expect(store.isDismissed('claude')).toBe(false)
  })
})

describe('the order', () => {
  it('b before a, with c as it was', async () => {
    const store = await started('a', 'b', 'c')
    await store.order('claude', [id(store, 'b'), id(store, 'a')])
    expect(names(store)).toEqual(['default', 'b', 'a', 'c'])
    expect(names(opened())).toEqual(['default', 'b', 'a', 'c'])
  })

  it("one with an unknown, a removed, System default's or another engine's id changes nothing", async () => {
    await link('codex', folder('x'))
    const store = await started('a', 'b', 'c')
    const [a, b, c] = ['a', 'b', 'c'].map((name) => id(store, name))
    await store.remove(c)
    const before = written()
    for (const other of ['nobody', c, defaultId(), id(store, 'x', 'codex')]) {
      expect(await store.order('claude', [b, other, a])).toBeNull()
    }
    expect(names(store)).toEqual(['default', 'a', 'b'])
    expect(written()).toBe(before)
  })

  it('answers the records it changed, and never a folder that nobody has signed in to', async () => {
    const store = await started('a', 'b', 'c')
    await store.setKey(id(store, 'a'), W)
    now += HOUR
    const changed = await store.order('claude', [id(store, 'b'), id(store, 'a')])
    expect(changed!.map((each) => [each.key, each.place.at])).toEqual([[W, now]])
    expect(store.shared()).toEqual(changed)
    expect(await store.order('claude', [id(store, 'c'), id(store, 'b')])).toEqual([])
    expect(names(store)).toEqual(['default', 'c', 'a', 'b'])
  })

  it('passes no account that only another computer has', async () => {
    const store = await started('a', 'b')
    await store.setKey(id(store, 'a'), W)
    await store.setKey(id(store, 'b'), X)
    const place = (key: string) => store.shared().find((each) => each.key === key)!.place.value
    await store.hear([record(Y, { place: { value: (place(W) + place(X)) / 2, at: 0 } })], now)
    await store.order('claude', [id(store, 'b'), id(store, 'a')])
    expect(place(X)).toBeLessThan(place(Y))
    expect(place(Y)).toBeLessThan(place(W))
  })
})

describe('names', () => {
  it('a name stands at once, after a restart, and until it is taken off', async () => {
    const store = await started('a')
    const a = id(store, 'a')
    await store.setKey(a, W)
    const [named] = (await store.rename(a, 'Work'))!
    expect(named).toMatchObject({ key: W, name: { value: 'Work', at: now } })
    expect(store.shared()).toEqual([named])
    expect(rows(opened())).toEqual([['default', null, null], ['a', 'Work', 1]])
    expect((await store.rename(a, null))![0].name).toEqual({ value: null, at: now + 1 })
    expect(rows(store)[1]).toEqual(['a', null, 1])
  })

  it('trims what was typed, and takes no name another computer would drop', async () => {
    const store = await started('a')
    const a = id(store, 'a')
    expect(await store.rename(a, '  Work ')).toEqual([])
    const before = written()
    for (const bad of ['', '  ', 'x'.repeat(NAME_MAX + 1), 'Wo\u0007rk']) expect(await store.rename(a, bad)).toBeNull()
    expect(rows(store)[1]).toEqual(['a', 'Work', 1])
    expect(written()).toBe(before)
  })

  it('a name typed again is the later word, also when it reads the same', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    await store.rename(id(store, 'a'), 'Work')
    const elsewhere = record(W, { name: { value: 'Job', at: now + 5 } })
    now += 10
    await store.rename(id(store, 'a'), 'Work')
    await store.hear([elsewhere], now)
    expect(rows(store)[1][1]).toBe('Work')
  })

  it('System default, a removed account and an id nobody has take none', async () => {
    const store = await started('a')
    await store.setKey(defaultId(), W)
    const a = id(store, 'a')
    await store.remove(a)
    const before = written()
    for (const none of [defaultId(), a, 'nobody']) expect(await store.rename(none, 'Work')).toBeNull()
    expect(written()).toBe(before)
  })

  it('typed before the folder was signed in, it goes to the account, with the place and the number', async () => {
    const store = await started('a', 'b')
    const b = id(store, 'b')
    expect(await store.rename(b, 'Work')).toEqual([])
    expect(await store.order('claude', [b, id(store, 'a')])).toEqual([])
    const before = rows(store)
    expect(before).toEqual([['default', null, null], ['b', 'Work', 2], ['a', null, 1]])
    const made = await store.setKey(b, W)
    expect(made).toEqual([{
      engine: 'claude', key: W, name: { value: 'Work', at: NOW }, place: { value: NOW, at: NOW }, number: { value: 2, at: NOW },
    }])
    expect(store.shared()).toEqual(made)
    expect(rows(store)).toEqual(before)
    expect(await store.setKey(b, W)).toEqual([])
  })

  it('a name the account has already wins over the one typed here before, and its own place and number show', async () => {
    const store = await started('a', 'b')
    await store.rename(id(store, 'a'), 'Typed')
    await store.hear([record(W, { name: { value: 'Work', at: 5 }, place: { value: NOW + 50, at: 0 }, number: { value: 7, at: 5 } })], now)
    expect(await store.setKey(id(store, 'a'), W)).toEqual([])
    expect(rows(store)).toEqual([['default', null, null], ['b', null, 2], ['a', 'Work', 7]])
  })

  it.each([
    ['was never named', undefined],
    ['had its name taken off', { value: null, at: NOW + 500 }],
  ])('a name typed here goes to an account another computer told of that %s', async (_, name) => {
    const store = await started('a')
    await store.rename(id(store, 'a'), 'Typed')
    await store.hear([record(W, name ? { name } : {})], now)
    const changed = await store.setKey(id(store, 'a'), W)
    expect(changed).toEqual([record(W, { name: { value: 'Typed', at: name ? NOW + 501 : NOW } })])
    expect(rows(store)[1]).toEqual(['a', 'Typed', 1])
  })

  it('a folder that is signed out keeps its name, place and number, and a name given there is the account\'s', async () => {
    const store = await started('a', 'b')
    const a = id(store, 'a')
    await store.setKey(a, W)
    await store.rename(a, 'Work')
    const before = rows(store)
    expect(await store.setKey(a, null)).toEqual([])
    expect(store.list('claude')[1].key).toBeNull()
    expect(rows(store)).toEqual(before)
    expect(await store.rename(a, 'Job')).toMatchObject([{ key: W, name: { value: 'Job' } }])
    await store.setKey(a, W)
    expect(rows(store)[1]).toEqual(['a', 'Job', 1])
  })

  it('a folder signed in with another account shows that one\'s; one nobody knew stands where the row stood', async () => {
    const store = await started('a', 'b', 'c')
    const [a, b, c] = ['a', 'b', 'c'].map((name) => id(store, name))
    await store.setKey(a, W); await store.setKey(b, X); await store.setKey(c, Y)
    await store.rename(b, 'Work')
    now += HOUR
    const [made] = await store.setKey(b, Z)
    expect(made).toEqual({ engine: 'claude', key: Z, place: { value: NOW + 1, at: 0 }, number: { value: 4, at: now } })
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1], ['b', null, 4], ['c', null, 3]])
    expect(await store.setKey(b, W)).toEqual([])
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1], ['b', null, 1], ['c', null, 3]])
    expect(await store.setKey(b, X)).toEqual([])
    expect(rows(store)[2]).toEqual(['b', 'Work', 2])
  })

  it('two folders with one key have one name, one place and one number', async () => {
    const store = await started('a', 'b', 'c')
    const [a, b, c] = ['a', 'b', 'c'].map((name) => id(store, name))
    for (const each of [a, c]) await store.setKey(each, W)
    await store.rename(c, 'Work')
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1], ['c', 'Work', 1], ['b', null, 2]])
    await store.order('claude', [b, a])
    expect(names(store)).toEqual(['default', 'b', 'a', 'c'])
  })

  it('System default has the name its account has where it was added, and no number', async () => {
    const store = await started('a')
    expect(await store.setKey(defaultId(), W)).toEqual([])
    expect(store.shared()).toEqual([])
    await store.hear([record(W, { name: { value: 'Work', at: 5 } })], now)
    expect(rows(store)[0]).toEqual(['default', 'Work', null])
    await store.setKey(defaultId(), null)
    expect(rows(store)[0]).toEqual(['default', null, null])
  })

  it('a key told for a folder that is removed or not here changes nothing', async () => {
    const store = await started('a')
    const a = id(store, 'a')
    await store.remove(a)
    const before = written()
    for (const none of [a, 'nobody']) expect(await store.setKey(none, W)).toEqual([])
    expect(written()).toBe(before)
  })
})

describe('numbers', () => {
  it('are 1, 2, 3 as accounts are added, for each engine, and a drag, a name and a restart change none', async () => {
    const store = await started()
    for (const name of ['c', 'a', 'b']) {
      await link('claude', folder(name))
      now += HOUR
      expect(await store.add('claude', join(home, name))).toEqual(store.list('claude').at(-1))
    }
    await link('codex', folder('x'))
    await store.add('codex', join(home, 'x'))
    const numbers = (of: AccountStore) => Object.fromEntries(rows(of).slice(1).map(([name, , number]) => [name, number]))
    expect(rows(store)).toEqual([['default', null, null], ['c', null, 1], ['a', null, 2], ['b', null, 3]])
    expect(rows(store, 'codex')[1]).toEqual(['x', null, 1])
    await store.order('claude', [id(store, 'b'), id(store, 'c')])
    await store.rename(id(store, 'a'), 'Work')
    const again = opened()
    await again.look()
    expect(numbers(again)).toEqual({ c: 1, a: 2, b: 3 })
  })

  it('two added at once get two, in their order', async () => {
    const store = await started()
    await link('claude', folder('b')); await link('claude', folder('a'))
    await Promise.all(['b', 'a'].map((name) => store.add('claude', join(home, name))))
    expect(rows(store)).toEqual([['default', null, null], ['b', null, 1], ['a', null, 2]])
  })

  it('2 removed, the next is 4, and 2 signed in again is 2, with its name and place', async () => {
    const store = await started('a', 'b', 'c')
    const [a, b, c] = ['a', 'b', 'c'].map((name) => id(store, name))
    await store.setKey(a, W); await store.setKey(b, X); await store.setKey(c, Y)
    await store.rename(b, 'Work')
    await store.remove(b)
    await store.look()
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1], ['c', null, 3]])
    await link('claude', folder('d'))
    await store.add('claude', join(home, 'd'))
    expect(rows(store).at(-1)).toEqual(['d', null, 4])
    await store.forget(b)
    expect((await store.add('claude', join(home, 'b'))).key).toBeNull()
    expect(await store.setKey(b, X)).toEqual([])
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1], ['b', 'Work', 2], ['c', null, 3], ['d', null, 4]])
  })

  it('a folder never signed in is a new one when it is linked again: no name, the next number, last', async () => {
    const store = await started('a', 'b')
    const a = id(store, 'a')
    await store.rename(a, 'Work')
    await store.remove(a)
    await store.forget(a)
    await store.add('claude', join(home, 'a'))
    expect(rows(store)).toEqual([['default', null, null], ['b', null, 2], ['a', null, 3]])
  })

  it('the next is past the highest of the accounts other computers have too, and stands last', async () => {
    const store = await started()
    await store.hear([record(W, { number: { value: 6, at: 5 }, place: { value: NOW + HOUR, at: 0 } })], now)
    for (const name of ['a', 'b']) { await link('claude', folder(name)); await store.add('claude', join(home, name)) }
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 7], ['b', null, 8]])
    await store.setKey(id(store, 'b'), W)
    expect(rows(store)).toEqual([['default', null, null], ['b', null, 6], ['a', null, 7]])
  })

  it('one that is not there is not added', async () => {
    const store = await started('a')
    const before = written()
    await expect(store.add('claude', join(home, 'nowhere'))).rejects.toThrow('not there')
    expect(written()).toBe(before)
  })
})

// A removed account's folder goes, and the next account Harness makes takes its path (#5896).
describe('a removed folder', () => {
  /** A folder Harness made for an account, linked. */
  const made = async (name: string): Promise<string> => {
    const path = join(harnessRoot('data', home), 'claude-profiles', name)
    mkdirSync(path, { recursive: true })
    await link('claude', path)
    return path
  }

  it('forget drops a removed record, and its account row stays', async () => {
    const store = await started('a', 'b')
    const [a, b] = [id(store, 'a'), id(store, 'b')]
    await store.setKey(a, W)
    await store.rename(a, 'Work')
    await store.rename(b, 'Mine')
    await store.remove(a); await store.remove(b)
    for (const each of [a, b, defaultId()]) await store.forget(each)
    for (const each of [a, b]) expect(readFileSync(file(), 'utf8')).not.toContain(each)
    for (const each of [store, opened()]) {
      expect(each.removedFolders()).toEqual([])
      expect(rows(each)).toEqual([['default', null, null]])
      expect(each.known('claude', W)).toEqual({ name: 'Work', number: 1 })
    }
  })

  it("add at a removed record's path, once that is forgotten, is a new account: adding, no key, no login", async () => {
    const path = await made('1')
    const store = await started('b')
    const a = id(store, '1')
    await store.setKey(a, W)
    await store.rename(a, 'Work')
    await store.remove(a)
    // Its folder deleted, and the next account made in its place, marked until somebody signs in.
    rmSync(path, { recursive: true })
    mkdirSync(path)
    writeFileSync(join(path, ADDING), '')
    await store.forget(a)
    const fresh = { id: a, engine: 'claude', home: path, name: null, made: true, key: null, number: 3, adding: true }
    expect(await store.add('claude', path)).toEqual(fresh)
    const again = opened()
    await again.look()
    for (const each of [store, again]) {
      expect(each.list('claude').find((account) => account.id === a)).toEqual(fresh)
      expect(each.removedFolders()).toEqual([])
      expect(each.known('claude', W)).toEqual({ name: 'Work', number: 1 })
    }
    expect(readAccountKeys(data)[a]).toBeUndefined()
  })

  // A removed account's folder number is never given again (folders.ts `newFolder`): its record may be forgotten, its
  // number stays taken.
  it('lastNumber is the highest number a folder Harness made has had, kept once its record goes, and read from the records of an older file', async () => {
    await made('3')
    await made('7')
    await link('claude', folder('mine'))
    const store = await started()
    expect([store.lastNumber('claude'), store.lastNumber('codex')]).toEqual([7, 0])
    const seven = id(store, '7')
    await store.remove(seven)
    await store.forget(seven)
    for (const each of [store, opened()]) expect(each.lastNumber('claude')).toBe(7)
    // An older release wrote no number: the highest of its records is read as it.
    const { lastNumbers, ...older } = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>
    expect(lastNumbers).toEqual({ claude: 7, codex: 0 })
    writeFileSync(file(), JSON.stringify(older))
    expect(opened().lastNumber('claude')).toBe(3)
  })

  it('removedFolders lists the records marked removed, and only those, with made and linked', async () => {
    const path = await made('1')
    await link('codex', folder('x'))
    const store = await started('a', 'b')
    const [m, a, x] = [id(store, '1'), id(store, 'a'), id(store, 'x', 'codex')]
    for (const each of [m, a, x]) await store.remove(each)
    const removed = (linked: boolean) => [
      { id: m, engine: 'claude', home: path, made: true, linked: true, removedFolder: expect.any(String) },
      { id: a, engine: 'claude', home: join(home, 'a'), made: false, linked, removedFolder: expect.any(String) },
      { id: x, engine: 'codex', home: join(home, 'x'), made: false, linked: true, removedFolder: expect.any(String) },
    ]
    expect(store.removedFolders()).toEqual(removed(true))
    // The person's folder off its list, and the made one gone while its path is still on it.
    writeFileSync(CLAUDE_LINKED, JSON.stringify([path, join(home, 'b')]))
    rmSync(path, { recursive: true })
    await store.look()
    for (const each of [store, opened()]) expect(each.removedFolders()).toEqual(removed(false))
  })

  // A start deletes the folder that was removed, never another at its path (folders.ts `finishRemovals`).
  it('a mark keeps which folder it was, by its inode and birth, also once marked again; one of a folder that is gone says none', async () => {
    const path = await made('1'), store = await started('a'), m = id(store, '1'), a = id(store, 'a')
    const { ino, birthtimeNs } = statSync(path, { bigint: true })
    await store.remove(m)
    renameSync(path, join(home, 'was'))
    mkdirSync(path)
    await store.remove(m)
    await store.remove(a, false)
    for (const each of [store, opened()]) {
      expect(each.removedFolders().map(({ id: of, removedFolder }) => [of, removedFolder])).toEqual([[m, `${ino}:${birthtimeNs}`], [a, '']])
    }
    // Only a mark has it.
    await store.forget(m)
    await store.look()
    expect(readFileSync(file(), 'utf8').match(/removedFolder/g)).toHaveLength(1)
  })

  it("says plainly that the person's own Remove took it off, and keeps it: marked again by a start, and in every later write", async () => {
    const store = await started('a', 'b'), [a, b] = [id(store, 'a'), id(store, 'b')]
    await store.remove(a, true, true)
    await store.remove(a)
    await store.remove(b)
    const again = opened()
    await again.setKey(defaultId(), X)
    const kept = (JSON.parse(readFileSync(file(), 'utf8')) as { folders: Record<string, unknown>[] }).folders
    expect([a, b].map((each) => kept.find((one) => one.id === each)?.removedByPerson)).toEqual([true, undefined])
  })

  // A new folder is never made at one (folders.ts): a record a removal cut short left there would be given to it.
  it('homes names the path of every folder record, in every state, as it was linked and as it really is', async () => {
    const way = join(home, 'way')
    symlinkSync(folder('real'), way, 'junction')
    await link('claude', way)
    await link('codex', folder('x'))
    const store = await started('removed', 'there', 'gone')
    await store.remove(id(store, 'removed'))
    // Off its list and gone, its record left, as a removal cut short between the two leaves it.
    writeFileSync(CLAUDE_LINKED, JSON.stringify([way, join(home, 'removed'), join(home, 'there')]))
    rmSync(join(home, 'gone'), { recursive: true })
    await store.look()
    expect(store.list('claude').map(({ home: at }) => at)).toEqual([null, way, join(home, 'there')])
    for (const each of [store, opened()]) {
      expect([...each.homes('claude')].sort()).toEqual(['gone', 'real', 'removed', 'there', 'way'].map((name) => join(home, name)))
      expect([...each.homes('codex')]).toEqual([join(home, 'x')])
    }
  })
})

describe('what another computer tells of an account', () => {
  it('is kept for one that is not here, and shows once it is added', async () => {
    const store = await started('a')
    const told = record(W, { name: { value: 'Work', at: 5 }, number: { value: 3, at: 5 } })
    expect(await store.hear([told], now)).toEqual([told])
    expect(rows(store)[1]).toEqual(['a', null, 1])
    const again = opened()
    await again.setKey(id(store, 'a'), W)
    expect(rows(again)[1]).toEqual(['a', 'Work', 3])
  })

  it('shows at once for one that is here, and heard twice writes nothing', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    const told = { ...store.shared()[0], name: { value: 'Work', at: 5 } }
    expect(await store.hear([told], now)).toEqual([told])
    expect(rows(store)[1]).toEqual(['a', 'Work', 1])
    const before = written()
    expect(await store.hear([told], now)).toEqual([])
    expect(written()).toBe(before)
  })

  it('out of its bounds is dropped, and its neighbors stay', async () => {
    const store = await started()
    const heard = await store.hear([record(W), record(X, { name: { value: ' ', at: 5 } }), record(Y)], now)
    expect(heard).toEqual([record(W), record(Y)])
    expect(store.shared()).toEqual([record(W), record(Y)])
  })

  it('past 64 of an engine, the longest unchanged that are on no folder here go first', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    await store.setKey(defaultId(), X)
    const old = store.shared()[0]
    const codex = record(Y, { engine: 'codex', number: { value: 1, at: 1 } })
    const many = Array.from({ length: SHARED_MAX - 1 }, (_, i) => record(keyOf(i), { number: { value: i + 2, at: NOW + 10 + i } }))
    await store.hear([codex, ...many], now)
    expect(store.shared()).toHaveLength(SHARED_MAX + 1)
    // A drag and a name are changes too, so what was given its number first is not the one to go.
    await store.hear([{ ...many[0], name: { value: 'Work', at: NOW + 900 } }, { ...many[1], place: { value: 7, at: NOW + 900 } }], now)
    expect(await store.hear([record(X, { number: { value: 90, at: 1 } })], now)).toMatchObject([{ key: X }])
    const kept = () => store.shared().map((each) => each.key)
    expect(kept()).toEqual([W, Y, ...many.filter((_, i) => i !== 2).map((each) => each.key), X])
    expect(store.shared()[0]).toEqual(old)
    // One older than all that are kept is not, so it changed nothing.
    const before = written()
    expect(await store.hear([record(Z, { number: { value: 91, at: 2 } })], now)).toEqual([])
    expect(written()).toBe(before)
    expect(opened().shared()).toEqual(store.shared())
  })
})

describe('a Pause', () => {
  const pausedKeys = (store: AccountStore, engine: AccountEngine = 'claude') => [...store.paused(engine)]

  it('pause sets it, paused lists it, and Resume takes it off, also after the store is opened again from its file', async () => {
    const store = await started('a', 'b')
    await store.setKey(id(store, 'a'), W)
    await store.setKey(id(store, 'b'), X)
    const was = store.shared().find((each) => each.key === W)
    const [paused] = await store.pause('claude', W, true)
    expect(paused).toEqual({ ...was, paused: { value: true, at: now } })
    expect(store.shared()).toContainEqual(paused)
    expect([pausedKeys(store), pausedKeys(store, 'codex'), pausedKeys(opened())]).toEqual([[W], [], [W]])
    now += HOUR
    const [resumed] = await store.pause('claude', W, false)
    expect(resumed.paused).toEqual({ value: false, at: now })
    expect([pausedKeys(store), pausedKeys(opened())]).toEqual([[], []])
    // Nothing else of the account changed: its row is as it was.
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1], ['b', null, 2]])
  })

  it('pausing System default with no record makes one: the next number, last place, a place time of 0', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    await store.setKey(defaultId(), X)
    expect(store.known('claude', X)).toBeNull()
    const made = await store.pause('claude', X, true)
    expect(made).toEqual([{
      engine: 'claude', key: X, place: { value: NOW + 1, at: 0 }, number: { value: 2, at: NOW }, paused: { value: true, at: NOW },
    }])
    expect(store.shared()).toContainEqual(made[0])
    expect(store.known('claude', X)).toEqual({ name: null, number: 2 })
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 1]])
    await link('claude', folder('b'))
    await store.add('claude', join(home, 'b'))
    expect(rows(store).at(-1)).toEqual(['b', null, 3])
  })

  it('pausing an account that reads the same is written again, at a later time', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    await store.pause('claude', W, true)
    // Resumed on a computer whose clock is an hour ahead, then paused here again: this is the later word.
    await store.hear([{ ...store.shared()[0], paused: { value: false, at: now + HOUR } }], now)
    now += 10
    expect((await store.pause('claude', W, true))[0].paused).toEqual({ value: true, at: NOW + HOUR + 1 })
    await store.hear([{ ...store.shared()[0], paused: { value: false, at: NOW + HOUR } }], now)
    expect(pausedKeys(store)).toEqual([W])
    now += 10
    const before = store.shared()[0].paused!.at
    expect((await store.pause('claude', W, true))[0].paused).toEqual({ value: true, at: before + 1 })
  })

  it('a record heard without paused keeps it, and hear answers no change for it', async () => {
    const store = await started('a')
    await store.setKey(id(store, 'a'), W)
    const [paused] = await store.pause('claude', W, true)
    // As an older computer, which knows no Pause, sends the record it holds.
    const { paused: _paused, ...older } = paused
    const before = written()
    expect(await store.hear([older], now)).toEqual([])
    expect(written()).toBe(before)
    const renamed = { ...older, name: { value: 'Work', at: now + 1 } }
    expect(await store.hear([renamed], now)).toEqual([{ ...renamed, paused: paused.paused }])
    expect(pausedKeys(store)).toEqual([W])
  })

  it('a Pause counts as a change for forgetOldest: past 64, a record paused last is kept before an older one', async () => {
    const store = await started()
    const many = Array.from({ length: SHARED_MAX }, (_, i) => record(keyOf(i), { number: { value: i + 1, at: NOW + 10 + i } }))
    await store.hear(many, now)
    now = NOW + 900
    await store.pause('claude', keyOf(0), true)
    await store.hear([record(keyOf(SHARED_MAX), { number: { value: SHARED_MAX + 1, at: NOW + 500 } })], now)
    const kept = store.shared().map((each) => each.key)
    expect(kept).toHaveLength(SHARED_MAX)
    expect(kept).toContain(keyOf(0))
    expect(kept).not.toContain(keyOf(1))
  })
})

describe('cooldowns', () => {
  it('for one limit the later end wins, whichever comes first', async () => {
    const early = cooldown(W), late = cooldown(W, { until: NOW + 2 * HOUR })
    const store = await started()
    expect(await store.cool([early], now)).toEqual([early])
    expect(await store.cool([late], now)).toEqual([late])
    expect(await store.cool([early], now)).toEqual([])
    expect(store.limits(now)).toEqual([late])
    expect(opened().limits(now)).toEqual([late])
  })

  it('each window, each model and each account has its own', async () => {
    const all = [
      cooldown(W), cooldown(W, { window: 'seven_day' }), cooldown(X), cooldown(W, { engine: 'codex' }),
      cooldown(W, { window: 'model', model: 'Opus' }), cooldown(W, { window: 'model', model: 'Sonnet' }),
    ]
    const store = await started()
    await store.cool(all, now)
    expect(store.limits(now)).toHaveLength(all.length)
    expect(store.limits(now)).toEqual(expect.arrayContaining(all))
  })

  it('one heard again writes nothing, and one that is over is none', async () => {
    const store = await started()
    await store.cool([cooldown(W)], now)
    const before = written('accounts-state.json')
    expect(await store.cool([cooldown(W)], now)).toEqual([])
    expect(written('accounts-state.json')).toBe(before)
    expect(store.limits(NOW + HOUR)).toEqual([])
    expect(await store.cool([cooldown(X, { until: NOW })], now)).toEqual([])
  })

  it('a reading with room ends it at or after its hit, whichever comes first, and a later stop beats that', async () => {
    const hit = cooldown(W, { hitAt: NOW + 10 }), ended = { ...hit, ended: NOW + 10 }
    const again = cooldown(W, { hitAt: NOW + 20 })
    for (const heard of [[hit, ended], [ended, hit], [ended, { ...hit, ended: NOW + 9 }]]) {
      rmSync(file('accounts-state.json'), { force: true })
      const store = await started()
      for (const each of heard) await store.cool([each], now)
      expect(store.limits(now)).toEqual([])
      expect(await store.cool([again], now)).toEqual([again])
      expect(store.limits(now)).toEqual([again])
      expect(await store.cool([ended], now)).toEqual([])
      expect(store.limits(now)).toEqual([again])
    }
  })

  it('two words of one that has not ended make none that has', async () => {
    const store = await started()
    await store.cool([cooldown(W, { hitAt: 0 })], now)
    await store.cool([cooldown(W, { hitAt: 0, until: NOW + 2 * HOUR })], now)
    expect(store.limits(now)).toEqual([cooldown(W, { hitAt: 0, until: NOW + 2 * HOUR })])
  })

  it('one that ended stays so after a restart, and the others stay', async () => {
    const week = cooldown(W, { window: 'seven_day' })
    const store = await started()
    await store.cool([cooldown(W), week], now)
    await store.cool([cooldown(W, { ended: NOW + 1 })], now)
    const restarted = opened()
    // An older word of it, from another computer.
    expect(await restarted.cool([cooldown(W)], now)).toEqual([])
    expect(restarted.limits(now)).toEqual([week])
  })

  it('all that are held, for another computer, are with the ended ones, each until its time', async () => {
    const week = cooldown(X, { window: 'seven_day', until: NOW + 2 * HOUR })
    const store = await started()
    expect(store.held(now)).toEqual([])
    await store.cool([cooldown(W), week], now)
    await store.cool([cooldown(W, { ended: NOW + 1 })], now)
    expect(store.limits(now)).toEqual([week])
    expect(store.held(now)).toEqual([week, cooldown(W, { ended: NOW + 1 })])
    expect(opened().held(now)).toEqual([week, cooldown(W, { ended: NOW + 1 })])
    expect(store.held(NOW + HOUR)).toEqual([week])
    expect(store.held(NOW + 2 * HOUR)).toEqual([])
  })

  it("two models' weeks on one account: a reading with room for one ends that one, and the other stays", async () => {
    const opus = cooldown(W, { window: 'model', model: 'Opus' }), sonnet = cooldown(W, { window: 'model', model: 'Sonnet' })
    const store = await started()
    await store.cool([opus, sonnet], now)
    expect(await store.cool([{ ...sonnet, ended: NOW + 1 }], now)).toEqual([{ ...sonnet, ended: NOW + 1 }])
    expect(store.limits(now)).toEqual([opus])
    // An older word of the one that ended does not bring it back.
    expect(await store.cool([{ ...opus, ended: NOW + 2 }, sonnet], now)).toEqual([{ ...opus, ended: NOW + 2 }])
    expect(store.limits(now)).toEqual([])
  })

  it('keeps the 64 that end last', async () => {
    const all = Array.from({ length: 65 }, (_, i) => cooldown(keyOf(i), { until: NOW + HOUR + (i * 7) % 65 }))
    const store = await started()
    const changed = await store.cool(all, now)
    expect(changed).toHaveLength(64)
    expect(store.limits(now).map((each) => each.key).sort()).toEqual(all.slice(1).map((each) => each.key).sort())
    expect(await store.cool([all[0]], now)).toEqual([])
  })

  it.each<[string, object]>([
    ['32 days ahead', { until: NOW + 32 * DAY }],
    ['that ends at no whole number', { until: NOW + 0.5 }],
    ['hit at no time', { hitAt: undefined }],
    ['hit 32 days ahead', { hitAt: NOW + 32 * DAY }],
    ['ended at no time', { ended: null }],
    ['of another engine', { engine: 'gemini' }],
    ['of a key that is not one', { key: 'someone@example.invalid' }],
    ['of another window', { window: 'monthly' }],
    ["of a model's week, with no model", { window: 'model' }],
    ['of a model with no name', { window: 'model', model: '' }],
  ])('one %s is dropped, its neighbors stay', async (_, over) => {
    const store = await started()
    const bad = { ...cooldown(Y), ...over } as Cooldown
    expect(await store.cool([cooldown(W), bad, null as unknown as Cooldown, cooldown(X)], now)).toEqual([cooldown(W), cooldown(X)])
  })

  it('picking an account at its limit sets that aside here until it ends, and it still shows', async () => {
    const store = await started('a', 'b')
    const b = id(store, 'b')
    await store.setKey(id(store, 'a'), W); await store.setKey(b, X)
    const week = cooldown(X, { window: 'seven_day', until: NOW + 2 * HOUR })
    await store.cool([cooldown(W), cooldown(X), week], now)
    await store.use('claude', b)
    expect(store.cooldowns(now)).toEqual([cooldown(W)])
    // The same one heard again, and a later word of it.
    await store.cool([cooldown(X, { hitAt: NOW + 5 })], now)
    expect(store.cooldowns(now)).toEqual([cooldown(W)])
    expect(store.limits(now)).toHaveLength(3)
    const again = opened()
    expect(again.cooldowns(now)).toEqual([cooldown(W)])
    // The week's own ends later. A limit met after the first one ended counts.
    now = NOW + HOUR
    const next = cooldown(X, { until: NOW + 6 * HOUR, hitAt: now })
    await again.cool([next], now)
    expect(again.cooldowns(now)).toEqual([next])
    // Nothing is set aside for a pick of one with room, and what is over goes from the file.
    await again.use('claude', id(store, 'a'))
    expect(JSON.parse(readFileSync(file(), 'utf8')).aside).toEqual([expect.objectContaining({ key: X, window: 'seven_day' })])
  })
})

/** A stop at the 5-hour limit of the account `work`. */
const happened = (over: Partial<NewEvent> = {}): NewEvent =>
  ({ agentId: 'agent-1', at: NOW, account: 'work', kind: 'limit', limit: { window: '5h', resetsAt: NOW + HOUR }, ...over }) as NewEvent

describe('what happened to the agents', () => {
  const STATE = 'accounts-state.json'
  const switched = (over: object = {}): NewEvent => ({ agentId: 'agent-1', at: NOW + 5, account: 'home', kind: 'switched', by: 'agent', from: 'work', to: 'home', ...over })
  const write = (value: object) => writeFileSync(file(STATE), JSON.stringify(value), { mode: 0o600 })

  it('is kept in the write of the stop\'s limit, of the end of its switch, or in one of its own, numbered, over a restart too', async () => {
    const store = await started()
    writes.ofState = 0
    expect(await store.cool([cooldown(W)], now, [happened()])).toEqual([cooldown(W)])
    await store.endSwitch('agent-1', [switched()])
    const credits = happened({ agentId: 'agent-2', account: null, limit: { window: 'other', resetsAt: null } })
    await store.happened([credits])
    expect(writes.ofState).toBe(3)
    for (const each of [store, opened()]) {
      expect([each.events(now), each.seq()]).toEqual([[{ seq: 1, ...happened() }, { seq: 2, ...switched() }, { seq: 3, ...credits }], 3])
    }
  })

  it('is told once: the same again, after a restart too, is none, and writes nothing', async () => {
    await (await started()).happened([happened(), happened()])
    const store = opened()
    writes.ofState = 0
    await store.happened([happened()])
    await store.cool([], now, [happened({ limit: { window: 'other', resetsAt: null } } as Partial<NewEvent>)])
    expect([writes.ofState, store.seq()]).toEqual([0, 1])
    // The same moment of another agent, and a later one of its own.
    await store.happened([happened({ agentId: 'agent-2' }), happened({ at: NOW + 1 })])
    expect(store.events(now).map(({ seq, agentId, at }) => [seq, agentId, at])).toEqual([[1, 'agent-1', NOW], [2, 'agent-2', NOW], [3, 'agent-1', NOW + 1]])
  })

  it('of a day ago is none, and the numbers go on', async () => {
    const store = await started()
    await store.happened([happened({ at: NOW - DAY }), happened({ at: NOW - DAY + 1 })])
    expect(store.events(now).map(({ seq, at }) => [seq, at])).toEqual([[1, NOW - DAY + 1]])
    now = NOW + 1
    expect([store.events(now), store.seq(), opened().seq()]).toEqual([[], 1, 1])
    await store.happened([happened({ at: now })])
    expect(JSON.parse(readFileSync(file(STATE), 'utf8'))).toMatchObject({ events: [{ seq: 2 }], seq: 2 })
  })

  it('is the last 64: one more drops the first, which is not told again as its transcript is read again', async () => {
    const store = await started()
    for (let i = 0; i < 65; i++) await store.happened([happened({ at: NOW + i })])
    await store.happened([happened()])
    for (const each of [store, opened()]) {
      expect(each.events(now).map(({ seq }) => seq)).toEqual(Array.from({ length: 64 }, (_, i) => i + 2))
      expect(each.seq()).toBe(65)
    }
  })

  it('a file from before there was any loads with all it has, and one without them again starts from the first', async () => {
    const before = { cooldowns: [cooldown(W)], picks: [{ agentId: 'agent-1', at: NOW }], handled: [], switches: [] }
    write(before)
    const store = await started()
    expect([store.events(now), store.seq(), store.limits(now), store.pickedAt('agent-1')]).toEqual([[], 0, [cooldown(W)], NOW])
    await store.happened([happened()])
    // An older version finds all it had as it was, and leaves out what it doesn't know with its next change.
    expect(JSON.parse(readFileSync(file(STATE), 'utf8'))).toEqual({ ...before, moves: [], events: [{ seq: 1, ...happened() }], seq: 1, signIns: [] })
    write(before)
    expect([opened().events(now), opened().seq()]).toEqual([[], 0])
  })

  it('the numbers never go back: not below the last that is kept, in a file that lost count', async () => {
    const events = [{ seq: 9, ...switched() }, { seq: 7, ...happened() }]
    for (const seq of [3, -1, '12', undefined]) {
      write({ events, seq })
      const store = opened()
      expect([store.events(now).map((each) => each.seq), store.seq()]).toEqual([[7, 9], 9])
    }
  })

  it.each<[string, unknown]>([
    ['that is nothing', null], ['with no number', { ...happened() }], ['of no agent', { seq: 1, ...happened({ agentId: '' }) }],
    ['of no time', { seq: 1, ...happened(), at: 'noon' }], ['of an account that is no id', { seq: 1, ...happened(), account: 5 }],
    ['of another kind', { seq: 1, ...happened(), kind: 'sleeping' }], ['of a limit that is none', { seq: 1, ...happened(), limit: null }],
    ['of another window', { seq: 1, ...happened(), limit: { window: 'year', resetsAt: null } }],
    ['of a limit that resets at no time', { seq: 1, ...happened(), limit: { window: 'week' } }],
    ['of a switch nobody asked for', { seq: 1, ...switched(), by: 'cat' }],
  ])('one in the file %s is dropped, its neighbors stay', async (_, bad) => {
    const kept = [{ seq: 1, ...happened() }, { seq: 3, ...switched({ kind: 'not_switched', why: 'went_back' }) }]
    write({ events: [kept[0], bad, kept[1]], seq: 3 })
    expect(opened().events(now)).toEqual(kept)
  })

  it('one in the file has nothing that is not its own', () => {
    const planted = 'planted@example.invalid'
    const model = { window: 'model', model: 'Opus', resetsAt: null } as const
    write({ events: [
      { seq: 1, ...happened({ limit: { ...model, email: planted } } as object), email: planted, by: planted },
      { seq: 2, ...happened({ limit: { window: 'model', model: 7, resetsAt: null } } as object) },
      { seq: 3, ...switched({ why: planted, to: 5, from: undefined }), limit: planted },
    ], seq: 3 })
    const bare = { agentId: 'agent-1', at: NOW + 5, account: 'home', kind: 'switched', by: 'agent' }
    expect(opened().events(now)).toEqual([
      { seq: 1, ...happened({ limit: model }) }, { seq: 2, ...happened({ limit: { window: 'model', resetsAt: null } }) }, { seq: 3, ...bare },
    ])
  })
})

describe('what the switch keeps', () => {
  const stop = (over: Partial<Stop> = {}): Stop => ({
    id: 'stop-1', agentId: 'agent-1', engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + HOUR, at: NOW, ...over,
  })
  const switching = (over: Partial<SwitchRecord> = {}): SwitchRecord => ({
    agentId: 'agent-1', engine: 'claude', stop: 'stop-1', from: 'from', to: 'to', by: 'auto', named: false, self: false,
    mayEnd: 0, step: 'waiting', said: false, creationId: 'creation', inputId: 'input', at: NOW, ...over,
  })
  const kept = () => JSON.parse(readFileSync(file('accounts-state.json'), 'utf8'))

  it('when the person last picked for that agent: the account in use is for those that start, and moves none', async () => {
    const store = await started('a')
    expect(store.pickedAt('agent-1')).toBe(0)
    await store.pickFor('agent-1', NOW + 5)
    now = NOW + 10
    await store.use('claude', id(store, 'a'))
    for (const each of [store, opened()]) expect(['agent-1', 'agent-2'].map((agent) => each.pickedAt(agent))).toEqual([NOW + 5, 0])
    await store.pickFor('agent-1', NOW + 20)
    expect(store.pickedAt('agent-1')).toBe(NOW + 20)
  })

  it('a stop that was answered, over a restart too, until its reset', async () => {
    const store = await started()
    await store.handle(stop())
    await store.handle(stop({ id: 'stop-2', resetsAt: null }))
    for (const each of [store, opened()]) expect(['stop-1', 'stop-2', 'stop-3'].map((one) => each.handled(one))).toEqual([true, true, false])
    // Past it no stop counts, so nothing is kept of it. One that names no reset lasts 5 hours.
    now = NOW + HOUR
    await store.handle(stop({ id: 'stop-3', resetsAt: NOW + 2 * HOUR }))
    expect(kept().handled.map((each: { id: string }) => each.id)).toEqual(['stop-2', 'stop-3'])
  })

  it('one switch for each agent, at its last step, over a restart too; one of more than a day ago is none', async () => {
    const store = await started()
    await store.saveSwitch(switching())
    await store.saveSwitch(switching({ step: 'copying' }))
    await store.saveSwitch(switching({ agentId: 'agent-2', stop: null, by: 'tap', at: NOW + HOUR }))
    for (const each of [store, opened()]) {
      expect(each.switches(now)).toEqual([switching({ step: 'copying' }), switching({ agentId: 'agent-2', stop: null, by: 'tap', at: NOW + HOUR })])
      expect(each.switches(NOW + 24.5 * HOUR).map((one) => one.agentId)).toEqual(['agent-2'])
    }
    await store.endSwitch('agent-1')
    expect(opened().switches(now).map((one) => one.agentId)).toEqual(['agent-2'])
  })

  // Move all (#5820): the batch each engine has under way, so that a daemon that restarts goes on with it.
  const batch = (over: Partial<Batch> = {}): Batch => ({
    engine: 'claude', moveId: 'move-1', to: 'acc-l', at: NOW, now: false, waiting: ['agent-2', 'agent-3'], asked: ['agent-1'], moved: [], stayed: [], ...over,
  })

  it('one Move all for each engine, over a restart too; one of more than a day ago is none, and an ended one is dropped', async () => {
    const store = await started()
    await store.keepMove('claude', batch())
    await store.keepMove('claude', batch({ waiting: ['agent-3'], asked: ['agent-2'], moved: ['agent-1'] }))
    const stayed: Batch['stayed'] = [{ agentId: 'agent-9', why: 'draft' }, { agentId: 'agent-8', why: 'lab_refused', from: 'acc-k' }]
    await store.keepMove('codex', batch({ engine: 'codex', moveId: 'move-2', at: NOW + HOUR, now: true, stayed }))
    for (const each of [store, opened()]) {
      expect(each.moves(now)).toEqual([
        batch({ waiting: ['agent-3'], asked: ['agent-2'], moved: ['agent-1'] }),
        batch({ engine: 'codex', moveId: 'move-2', at: NOW + HOUR, now: true, stayed }),
      ])
      expect(each.moves(NOW + 24.5 * HOUR).map((one) => one.engine)).toEqual(['codex'])
    }
    await store.keepMove('claude', null)
    expect(opened().moves(now).map((one) => one.engine)).toEqual(['codex'])
  })

  // One went at a time until #6398, and the record named that one, or none.
  it.each<[string, unknown, string[]]>([
    ['one, as an older version wrote it', 'agent-1', ['agent-1']], ['none, as an older version wrote it', null, []],
    ['four', ['agent-1', 'agent-4', 'agent-5', 'agent-6'], ['agent-1', 'agent-4', 'agent-5', 'agent-6']],
    ['more than go side by side, and what is no agent', ['agent-1', 7, 'agent-4', 'agent-5', 'agent-6', 'agent-7'], ['agent-1', 'agent-4', 'agent-5', 'agent-6']],
  ])('reads who of a Move all was under way: %s', async (_, asked, read) => {
    const store = await started()
    await store.keepMove('claude', batch())
    const state = kept()
    state.moves = [{ ...batch(), asked }]
    writeFileSync(file('accounts-state.json'), JSON.stringify(state), { mode: 0o600 })
    expect(opened().moves(now).map((one) => one.asked)).toEqual([read])
  })

  it('reads the account one stayed back on only as an id: one that is none is left out, and the agent still stayed', async () => {
    const store = await started()
    await store.keepMove('codex', batch({ engine: 'codex' }))
    const state = kept()
    state.moves = [{ ...batch({ engine: 'codex' }), stayed: [{ agentId: 'agent-1', why: 'lab_refused', from: 7 }] }]
    writeFileSync(file('accounts-state.json'), JSON.stringify(state), { mode: 0o600 })
    expect(opened().moves(now)[0].stayed).toEqual([{ agentId: 'agent-1', why: 'lab_refused' }])
  })

  it('reads a kept Move all within its bounds: a record out of them is dropped, and so is an agent past 256', async () => {
    const store = await started()
    await store.keepMove('claude', batch())
    const many = Array.from({ length: 300 }, (_, i) => `agent-${i}`)
    const state = kept()
    state.moves = [
      { ...batch(), waiting: many, moved: many, stayed: [...many.map((agentId) => ({ agentId, why: 'busy' })), { agentId: 'x', why: 'Not A Word' }] },
      { ...batch({ engine: 'codex' }), moveId: '' },
      { ...batch({ engine: 'codex' }), to: 7 },
      { ...batch({ engine: 'codex' }), asked: 3 },
      { ...batch({ engine: 'codex' }), now: 'yes' },
      'nonsense',
    ]
    writeFileSync(file('accounts-state.json'), JSON.stringify(state), { mode: 0o600 })
    const [read, ...rest] = opened().moves(now)
    expect(rest).toEqual([])
    expect([read.waiting.length, read.moved.length, read.stayed.length, read.stayed.at(-1)]).toEqual([256, 256, 256, { agentId: 'agent-255', why: 'busy' }])
  })

  it('a switch the person said Now to, and its Esc, over a restart too', async () => {
    const store = await started()
    await store.saveSwitch(switching({ now: true, interrupted: true }))
    for (const each of [store, opened()]) expect(each.switches(now)).toEqual([switching({ now: true, interrupted: true })])
  })

  it('nothing of an agent that is there no more', async () => {
    const store = await started()
    for (const agentId of ['agent-1', 'agent-2']) {
      await store.pickFor(agentId, NOW)
      await store.handle(stop({ id: `of ${agentId}`, agentId }))
      await store.saveSwitch(switching({ agentId }))
    }
    await store.happened([happened({ agentId: 'agent-2' }), happened()])
    await store.onlyAgents(['agent-2', 'agent-3'])
    const { picks, handled, switches, events, seq } = kept()
    expect([picks, handled, switches, events].map((list) => list.map((each: { agentId: string }) => each.agentId))).toEqual([['agent-2'], ['agent-2'], ['agent-2'], ['agent-2']])
    expect(seq).toBe(2)
  })

  it('256 agents at most, the newest', async () => {
    const store = await started()
    for (let i = 0; i <= 256; i++) await store.pickFor(`agent-${i}`, NOW + i)
    expect([store.pickedAt('agent-0'), store.pickedAt('agent-1')]).toEqual([0, NOW + 1])
    expect(kept().picks).toHaveLength(256)
  })

  it.each<[string, object]>([
    ['no agent', { agentId: 7 }], ['another engine', { engine: 'gemini' }], ['another step', { step: 'flying' }],
    ['nobody who asked', { by: 'cat' }], ['a stop that is none', { stop: 4 }], ['no time', { at: 'noon' }],
    ['no account to go to', { to: null }], ['no id for its message', { inputId: undefined }],
  ])('a switch in the file with %s is dropped, its neighbors stay', async (_, over) => {
    writeFileSync(file('accounts-state.json'), JSON.stringify({ switches: [{ ...switching(), ...over }, switching({ agentId: 'agent-2' })] }), { mode: 0o600 })
    expect((await started()).switches(now)).toEqual([switching({ agentId: 'agent-2' })])
  })

  it.each([true, -1, 'two', undefined])('a switch in the file whose count of commands that may end is %s ends none', async (mayEnd) => {
    writeFileSync(file('accounts-state.json'), JSON.stringify({ switches: [{ ...switching(), mayEnd }] }), { mode: 0o600 })
    expect((await started()).switches(now)).toEqual([switching({ mayEnd: 0 })])
  })
})

describe('the accounts whose login no longer works here (#6030)', () => {
  // Accounts, not logins: two accounts may share one login, each with its own renewal (#5899).
  const K = 'account-k', L = 'account-l'
  const DAY = 24 * HOUR
  const switching = (over: Partial<SwitchRecord> = {}): SwitchRecord => ({
    agentId: 'agent-1', engine: 'claude', stop: 'stop-1', from: 'from', to: 'to', by: 'auto', named: false, self: false,
    mayEnd: 0, step: 'waiting', said: false, creationId: 'creation', inputId: 'input', at: NOW, ...over,
  })
  const kept = () => JSON.parse(readFileSync(file('accounts-state.json'), 'utf8'))

  it('are marked by engine and account, over a restart too, until a sign-in there', async () => {
    const store = await started()
    await store.loginExpired('claude', K, 'agent-1', null)
    for (const each of [store, opened()]) expect([[...each.needsSignIn('claude')], [...each.needsSignIn('codex')]]).toEqual([[K], []])
    expect(kept().signIns).toEqual([{ engine: 'claude', id: K, at: NOW }])
    expect(await store.signedIn('claude', K)).toBe(true)
    expect(await store.signedIn('claude', K)).toBe(false)
    for (const each of [store, opened()]) expect([...each.needsSignIn('claude')]).toEqual([])
  })

  it('in one write with the switch the agent goes on with, which takes the place of the one it had', async () => {
    const store = await started()
    await store.saveSwitch(switching({ step: 'saying', said: true }))
    await store.saveSwitch(switching({ agentId: 'agent-2' }))
    const before = written('accounts-state.json')
    const next = switching({ from: 'to', to: 'to', tried: ['from', 'to'], creationId: 'next' })
    await store.loginExpired('claude', K, 'agent-1', next)
    const after = kept()
    expect(written('accounts-state.json')).not.toBe(before)
    expect([after.signIns.map((each: { id: string }) => each.id), after.switches]).toEqual([[K], [switching({ agentId: 'agent-2' }), next]])
    expect(opened().switches(now)).toEqual([switching({ agentId: 'agent-2' }), next])
    // None to go on with: the agent's switch is over.
    await store.loginExpired('claude', L, 'agent-2', null)
    expect(opened().switches(now)).toEqual([next])
  })

  it('a write that fails keeps neither', async () => {
    const store = await started()
    await store.saveSwitch(switching())
    const back = unreadable(file('accounts-state.json'))
    await expect(store.loginExpired('claude', K, 'agent-1', switching({ tried: ['from'] }))).rejects.toThrow()
    back()
    for (const each of [store, opened()]) expect([[...each.needsSignIn('claude')], each.switches(now)]).toEqual([[], [switching()]])
  })

  it('32 at most, the newest; one marked again is newer', async () => {
    const store = await started()
    const account = (i: number): string => `account-${i}`
    for (let i = 0; i < 33; i++) {
      now = NOW + i
      await store.loginExpired('claude', account(i), 'agent-1', null)
    }
    now = NOW + 40
    await store.loginExpired('claude', account(1), 'agent-1', null)
    expect([...opened().needsSignIn('claude')]).toEqual([...Array.from({ length: 31 }, (_, i) => account(i + 2)), account(1)])
    expect(kept().signIns).toHaveLength(32)
  })

  it('none older than 30 days, as the file is read', async () => {
    const store = await started()
    await store.loginExpired('claude', K, 'agent-1', null)
    now = NOW + 10 * DAY
    await store.loginExpired('codex', L, 'agent-1', null)
    now = NOW + 30 * DAY
    for (const each of [store, opened()]) expect([[...each.needsSignIn('claude')], [...each.needsSignIn('codex')]]).toEqual([[], [L]])
  })

  it.each<[string, object]>([
    ['another engine', { engine: 'gemini' }], ['an account that is none', { id: '' }], ['a login key in place of its account', { id: undefined, key: K }], ['no time', { at: 'noon' }],
    ['a time far ahead', { at: NOW + 40 * DAY }],
  ])('a mark in the file with %s is dropped, its neighbors stay', async (_, over) => {
    const mark = { engine: 'claude', id: K, at: NOW }
    writeFileSync(file('accounts-state.json'), JSON.stringify({ signIns: [{ ...mark, ...over }, { ...mark, id: L }, 'nonsense'] }), { mode: 0o600 })
    expect([...(await started()).needsSignIn('claude')]).toEqual([L])
  })

  it('the accounts a switch has been on, over a restart too; one that is none is dropped', async () => {
    const store = await started()
    const cut = { engine: '42 Tue Dec 29 10:01:00 2026', start: { from: 7, to: 1_007 } }
    for (const cuts of [[cut], [{ ...cut, next: { from: 9, to: 9 } }, { ...cut, start: null, next: null }], [{ ...cut, conversation: 's1', home: '/w/b' }]]) {
      await store.saveSwitch(switching({ cuts }))
      expect(opened().switches(now)).toEqual([switching({ cuts })])
    }
    await store.saveSwitch(switching({ tried: ['from', 'to'] }))
    expect(opened().switches(now)).toEqual([switching({ tried: ['from', 'to'] })])
    writeFileSync(file('accounts-state.json'), JSON.stringify({ switches: [{ ...switching(), tried: ['from', 7, ''] }, { ...switching({ agentId: 'agent-2' }), tried: 'from' }] }), { mode: 0o600 })
    expect((await started()).switches(now)).toEqual([switching({ tried: ['from'] }), switching({ agentId: 'agent-2' })])
  })
})

describe('what linked computers last said of who is signed in there', () => {
  it('has the name and the number the account shows everywhere, and none for one that was never added', async () => {
    const store = await started('a')
    await store.hear([record(X, { name: { value: 'Work', at: 1 }, number: { value: 1, at: 5 } }), record(Y, { number: { value: 2, at: 6 } })], now)
    // The folder here was given 1 too, and later.
    expect(store.known('claude', X)).toEqual({ name: 'Work', number: 1 })
    expect(store.known('claude', Y)).toEqual({ name: null, number: 2 })
    expect(store.known('claude', Z)).toBeNull()
    expect(store.known('codex', X)).toBeNull()
    expect(rows(store)).toEqual([['default', null, null], ['a', null, 3]])
  })

  const reading = (over: Partial<UsageWindow> = {}): UsageWindow => ({ window: 'five_hour', usedPercent: 40, resetsAt: NOW + HOUR, at: NOW, ...over })
  const heard = (machineId: string, over: Partial<Heard> = {}): Heard => ({
    machineId, at: NOW, accounts: [{ engine: 'claude', key: W, windows: [reading()] }], ...over,
  })

  it("replaces that computer's whole list, and survives a restart of the service", async () => {
    const store = await started()
    const mac = heard('mac'), dell = heard('dell', { accounts: [
      { engine: 'codex', key: X, windows: [reading({ window: 'seven_day', resetsAt: null }), reading({ window: 'model', model: 'Opus' })] },
      { engine: 'claude', key: X, windows: [] },
    ] })
    await store.heard(heard('mac', { accounts: [{ engine: 'codex', key: Y, windows: [] }] }))
    await store.heard(dell)
    await store.heard(mac)
    expect(store.elsewhere()).toEqual([dell, mac])
    expect(opened().elsewhere()).toEqual([dell, mac])
    await store.heard(heard('mac', { accounts: [] }))
    expect(store.elsewhere()).toEqual([dell, heard('mac', { accounts: [] })])
  })

  it("keeps the newest reading of each window while the account is in what that computer says, which has none after a restart", async () => {
    const store = await started()
    const says = async (...windows: UsageWindow[]) => {
      await store.heard(heard('mac', { at: now, accounts: [{ engine: 'claude', key: W, windows }] }))
      return store.elsewhere()[0].accounts[0].windows
    }
    const week = reading({ window: 'seven_day', usedPercent: 20, resetsAt: NOW + DAY })
    await says(reading({ usedPercent: 70 }), week)
    expect(await says()).toEqual([reading({ usedPercent: 70 }), week])
    expect(await says(reading({ at: NOW - 1 }))).toEqual([reading({ usedPercent: 70 }), week])
    now = NOW + 1
    expect(await says(reading({ usedPercent: 80, at: NOW + 1 }))).toEqual([reading({ usedPercent: 80, at: NOW + 1 }), week])
    // A model may have no week of its own any more: said no more, that one goes with its reset.
    const opus = reading({ window: 'model', model: 'Opus' }), both = [reading({ usedPercent: 80, at: NOW + 1 }), week]
    expect(await says(opus)).toEqual([...both, opus])
    // Any other goes with its reset too: a plan may have no such window any more.
    now = NOW + HOUR
    expect(await says()).toEqual([week])
    // From the future since this computer's clock was set back: nothing would ever be newer.
    now = NOW - HOUR
    expect(await says(reading({ window: 'seven_day', at: now }))).toEqual([reading({ window: 'seven_day', at: now })])
    await store.heard(heard('mac', { accounts: [] }))
    expect(await says()).toEqual([])
  })

  it('goes for a computer that is not linked any more', async () => {
    const store = await started()
    for (const machineId of ['mac', 'dell', 'pi']) await store.heard(heard(machineId))
    await store.unlinked(['dell', 'other'])
    expect(store.elsewhere()).toEqual([heard('dell')])
    expect(opened().elsewhere()).toEqual([heard('dell')])
  })

  it('is kept of 16 computers, those heard last, and of 32 accounts an engine', async () => {
    const store = await started()
    for (let i = 0; i < 17; i++) await store.heard(heard(`m${i}`, { at: NOW + (i + 5) % 17 }))
    expect(store.elsewhere()).toHaveLength(16)
    expect(store.elsewhere().map((each) => each.machineId)).not.toContain('m12')
    const accounts = (engine: AccountEngine) => Array.from({ length: 33 }, (_, i) => ({ engine, key: keyOf(i), windows: [] }))
    await store.heard(heard('m1', { at: NOW + 50, accounts: [...accounts('claude'), ...accounts('codex')] }))
    expect(store.elsewhere().find((each) => each.machineId === 'm1')!.accounts)
      .toEqual([...accounts('claude').slice(0, 32), ...accounts('codex').slice(0, 32)])
  })

  it.each<[string, unknown]>([
    ['of another engine', { engine: 'gemini', key: X, windows: [] }],
    ['of a key that is not one', { engine: 'claude', key: 'someone@example.invalid', windows: [] }],
    ['with no readings listed', { engine: 'claude', key: X }],
    ['listed twice', { engine: 'claude', key: W, windows: [] }],
    ['that is nothing', null],
  ])('an account %s is dropped, its neighbors stay', async (_, bad) => {
    const store = await started()
    const [w] = heard('mac').accounts, y = { engine: 'claude' as const, key: Y, windows: [] }
    await store.heard(heard('mac', { accounts: [w, bad as typeof w, y] }))
    expect(store.elsewhere()).toEqual([heard('mac', { accounts: [w, y] })])
  })

  it.each<[string, unknown]>([
    ['of another window', { ...reading(), window: 'monthly' }],
    ["of a model's week, with no model", reading({ window: 'model' })],
    ['with no percent', { ...reading(), usedPercent: null }],
    ['below nothing', reading({ usedPercent: -1 })],
    ['that resets at no time', { ...reading(), resetsAt: undefined }],
    ['that resets 32 days ahead', reading({ resetsAt: NOW + 32 * DAY })],
    ['taken at no time', { ...reading(), at: 'now' }],
    ['taken 32 days ahead', reading({ at: NOW + 32 * DAY })],
    ['that is nothing', null],
  ])('a reading %s is dropped, its neighbors stay', async (_, bad) => {
    const store = await started()
    const week = reading({ window: 'seven_day', usedPercent: 103.5 })
    await store.heard(heard('mac', { accounts: [{ engine: 'claude', key: W, windows: [reading(), bad as UsageWindow, week] }] }))
    expect(store.elsewhere()[0].accounts[0].windows).toEqual([reading(), week])
  })

  it('keeps 8 readings of an account, and nothing that is not its own', async () => {
    const store = await started()
    const windows = Array.from({ length: 9 }, (_, i) => reading({ window: 'model', model: `m${i}` }))
    const more = { ...heard('mac'), name: 'Mac Studio', accounts: [{
      engine: 'claude', key: W, email: 'someone@example.invalid', windows: windows.map((each) => ({ ...each, plan: 'max' })),
    }] }
    await store.heard(more as Heard)
    expect(store.elsewhere()).toEqual([heard('mac', { accounts: [{ engine: 'claude', key: W, windows: windows.slice(0, 8) }] })])
  })

  it.each<[string, object]>([
    ['with no computer', { machineId: '' }], ['of a computer that is not a text', { machineId: 5 }],
    ['heard at no time', { at: undefined }], ['with no list', { accounts: null }],
  ])('one %s changes nothing', async (_, over) => {
    const store = await started()
    await store.heard(heard('mac'))
    await store.heard({ ...heard('mac'), ...over } as Heard)
    expect(store.elsewhere()).toEqual([heard('mac')])
  })
})

describe('the two files', () => {
  it('changes made at once are all in them, each on the disk as its promise ends', async () => {
    const store = await started('a', 'b')
    const [a, b] = [id(store, 'a'), id(store, 'b')]
    await Promise.all([
      store.rename(a, 'Work').then(() => expect(readFileSync(file(), 'utf8')).toContain('"Work"')),
      store.rename(b, 'Home'), store.use('claude', b), store.setKey(a, W), store.cool([cooldown(X)], now),
    ])
    const again = opened()
    expect(rows(again)).toEqual([['default', null, null], ['a', 'Work', 1], ['b', 'Home', 2]])
    expect([again.picked('claude').account.id, again.list('claude')[1].key, again.limits(now)]).toEqual([b, W, [cooldown(X)]])
  })

  it('a write that fails rejects that change alone', async () => {
    const store = await started('a', 'b')
    const [a, b] = [id(store, 'a'), id(store, 'b')]
    await store.rename(a, 'Work')
    // Nothing is written over a folder with something in it.
    rmSync(file())
    mkdirSync(join(file(), 'full'), { recursive: true })
    await expect(store.rename(b, 'Lost')).rejects.toThrow()
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1], ['b', null, 2]])
    rmSync(file(), { recursive: true })
    await store.use('claude', b)
    expect(rows(opened())).toEqual(rows(store))
    expect(opened().picked('claude').account.id).toBe(b)
  })

  // Windows flushes no folder.
  it.runIf(process.platform !== 'win32')('a change is kept when it is in its place and only the folder would not flush', async () => {
    const store = await started('a')
    unflushed.folder = data
    await store.rename(id(store, 'a'), 'Work')
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1]])
    expect(rows(opened())).toEqual(rows(store))
  })

  it('one that cannot be parsed is set aside, and System default lists', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const name of ['accounts.json', 'accounts-state.json']) writeFileSync(file(name), '{"half')
    const store = opened()
    expect(names(store)).toEqual(['default'])
    expect(store.limits(now)).toEqual([])
    for (const name of ['accounts.json', 'accounts-state.json']) expect(readFileSync(file(`${name}.unreadable`), 'utf8')).toBe('{"half')
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('one whose read fails as the service starts is not written over: it is read again at the next change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = await started('a')
    await before.rename(id(before, 'a'), 'Work')
    renameSync(file(), `${file()}.kept`)
    mkdirSync(file())
    const store = opened()
    expect(names(store)).toEqual(['default'])
    await expect(store.look()).rejects.toThrow('accounts.json could not be read')
    rmSync(file(), { recursive: true })
    renameSync(`${file()}.kept`, file())
    await store.look()
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1]])
    warn.mockRestore()
  })

  it('keeps what is right in one that holds something else too', async () => {
    const before = await started('a', 'b')
    await before.setKey(id(before, 'a'), W)
    await before.rename(id(before, 'a'), 'Work')
    const saved = JSON.parse(readFileSync(file(), 'utf8'))
    saved.folders.push(null, 5, { engine: 'gemini' }, { engine: 'claude', home: 7 })
    saved.accounts.push({ engine: 'claude', key: 'x' })
    saved.heard = 'none'
    delete saved.folders.find((each: { home: string | null }) => each.home === join(home, 'b')).own
    writeFileSync(file(), JSON.stringify(saved))
    const store = opened()
    expect(rows(store)).toEqual([['default', null, null], ['a', 'Work', 1], ['b', null, 2]])
    writeFileSync(file(), '{"folders":{},"accounts":7}')
    expect(names(opened())).toEqual(['default'])
  })

  it('a clock set back loses no name', async () => {
    const before = await started('a', 'b')
    await before.setKey(id(before, 'a'), W)
    for (const name of ['a', 'b']) await before.rename(id(before, name), `My ${name}`)
    now = NOW - 400 * DAY
    expect(rows(opened())).toEqual([['default', null, null], ['a', 'My a', 1], ['b', 'My b', 2]])
  })

  // What was read in a folder before another account signed in there is the one's before.
  it('say since when a folder is another account\'s, a restart later too', async () => {
    const store = await started('a')
    const a = id(store, 'a')
    const says = () => readAccountKeys(data)[a]
    await store.setKey(a, W)
    now += 60_000
    await store.setKey(a, W)
    expect(says()).toEqual({ key: W })
    await store.setKey(a, X)
    expect(says()).toEqual({ key: X, since: now })
    const since = now
    now += 60_000
    await opened().setKey(a, X)
    expect(says()).toEqual({ key: X, since })
    // Signed out, or removed and added again: somebody else may have been there.
    await opened().setKey(a, null)
    now += 60_000
    await opened().setKey(a, X)
    expect(says()).toEqual({ key: X, since: now })
  })

  it("hold an account by its key alone, and readAccountKeys answers each folder's", async () => {
    expect(readAccountKeys(data)).toEqual({})
    await link('codex', folder('x'))
    const store = await started('a', 'b', 'c')
    const [a, b, c] = ['a', 'b', 'c'].map((name) => id(store, name))
    await store.setKey(defaultId(), W); await store.setKey(a, X); await store.setKey(b, Y); await store.setKey(c, Z)
    await store.setKey(id(store, 'x', 'codex'), Y)
    await store.setKey(b, null)
    // Nobody looks at who a removed folder is signed in as, so nothing is said of it.
    await store.remove(c)
    expect(readAccountKeys(data)).toEqual({ [defaultId()]: { key: W }, [a]: { key: X }, [id(store, 'x', 'codex')]: { key: Y } })
    await store.hear([{ ...record(W), email: 'someone@example.invalid' } as SharedAccount], now)
    expect(readFileSync(file(), 'utf8')).not.toContain('@')
    writeFileSync(file(), '{"half')
    expect(readAccountKeys(data)).toEqual({})
    expect(readFileSync(file(), 'utf8')).toBe('{"half')
  })
})

// Where the accounts ran in the core's process, as on Windows, each id was hashed with the core's machine id (#5962). A
// store that reads those files gives each account the id it has now, and what named it by the old one follows it.
describe('ids stored with a machine id', () => {
  const STATE = 'accounts-state.json'
  const RECORD = '{"files":{"CLAUDE.md":{"size":5,"time":1,"hash":"aa"}},"merged":{}}'
  const OTHER = '{"files":{},"merged":{}}'
  const LINE = '[accounts] account ids moved · 4'
  /** An id as a store with the core's machine id gave it. It is stored data, so its formula lives here alone. */
  const storedId = (engine: AccountEngine, pathOrDefault: string) =>
    createHash('sha256').update(`machine-1:${engine}:${pathOrDefault}`).digest('hex').slice(0, 16)
  const setups = () => join(data, 'accounts-setup')
  const recordOf = (account: string) => join(setups(), `${account}.json`)
  const records = () => Object.fromEntries(readdirSync(setups()).map((name) => [name, readFileSync(join(setups(), name), 'utf8')]))
  const endState = () => ({
    accounts: JSON.parse(readFileSync(file(), 'utf8')), state: JSON.parse(readFileSync(file(STATE), 'utf8')), records: records(),
  })
  /** Each id now, with the one stored for it. */
  let ids: [string, string][] = []
  const old = (account: string) => ids.find(([current]) => current === account)![1]
  /** [name] with each id written as it was stored, or as it is now. */
  const swap = (name: string, to: 'stored' | 'now') => {
    let text = readFileSync(file(name), 'utf8')
    for (const [current, stored] of ids) text = to === 'stored' ? text.replaceAll(current, stored) : text.replaceAll(stored, current)
    writeFileSync(file(name), text, { mode: 0o600 })
  }
  let [a, b] = ['', '']
  let switching: SwitchRecord
  let events: NewEvent[] = []
  /** What the files are once every id has moved: what the store wrote with the new ids, and a's record under its new one. */
  let expected: ReturnType<typeof endState>
  let logged: MockInstance<typeof console.log>

  // System default and two linked Claude folders, a switch under way from System default to a, its event, a stop on a, and
  // a's setup record, written by the store; then every id in them made the one stored with the machine id.
  beforeEach(async () => {
    logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    const store = await started('a', 'b')
    // Folders just linked had no id to move.
    expect(logged).not.toHaveBeenCalled()
    const def = store.list('claude')[0].id
    ;[a, b] = [id(store, 'a'), id(store, 'b')]
    switching = {
      agentId: 'agent-1', engine: 'claude', stop: 'stop-1', from: def, to: a, by: 'auto', named: false, self: false,
      mayEnd: 0, step: 'copying', said: false, creationId: 'creation', inputId: 'input', at: NOW,
    }
    events = [
      { agentId: 'agent-1', at: NOW, account: a, kind: 'limit', limit: { window: '5h', resetsAt: NOW + HOUR } },
      { agentId: 'agent-1', at: NOW + 5, account: a, kind: 'switched', by: 'auto', from: def, to: a },
    ]
    await store.saveSwitch(switching)
    await store.happened(events)
    mkdirSync(setups())
    writeFileSync(recordOf(a), RECORD)
    expected = endState()
    ids = ([['claude', 'default'], ['codex', 'default'], ['claude', join(home, 'a')], ['claude', join(home, 'b')]] as const)
      .map(([engine, path]): [string, string] => [profileId(engine, path), storedId(engine, path)])
    for (const name of ['accounts.json', STATE]) swap(name, 'stored')
    renameSync(recordOf(a), recordOf(old(a)))
  })
  afterEach(() => logged.mockRestore())

  it('a store written with machine-id ids is read back with the new ones, and its setup record and state follow', async () => {
    const store = opened()
    await store.look()
    expect(store.list('claude').map((each) => each.id)).toEqual([
      profileId('claude', 'default'), profileId('claude', join(home, 'a')), profileId('claude', join(home, 'b')),
    ])
    expect(records()).toEqual({ [`${a}.json`]: RECORD })
    expect(store.switches(now)).toEqual([switching])
    expect(store.list('claude').map((each) => each.id)).toContain(store.switches(now)[0].to)
    expect(store.events(now)).toEqual(events.map((each, i) => ({ seq: i + 1, ...each })))
    expect(endState()).toEqual(expected)
    // Both engines' System default, a and b: the count alone, with no id, path or name.
    expect(logged.mock.calls).toEqual([[LINE]])
  })

  it('a record already under the new id is kept, and the old one is dropped', async () => {
    writeFileSync(recordOf(a), OTHER)
    await opened().look()
    expect(records()).toEqual({ [`${a}.json`]: OTHER })
  })

  it('a second look finds nothing to do', async () => {
    await opened().look()
    expect(logged.mock.calls).toEqual([[LINE]])
    const kept = () => [written(), written(STATE), ...readdirSync(setups()).map((name) => written(join('accounts-setup', name)))]
    const before = kept()
    await opened().look()
    expect(logged.mock.calls).toEqual([[LINE]])
    expect(kept()).toEqual(before)
  })

  // accounts.json is saved last, so each crash leaves it with the old ids, and the next look does what is left.
  it.each([
    ['the new record is written, the old one still there', 1],
    ['the state names the new ids too', 2],
    ['the old record is dropped as well', 3],
  ])('a look cut short once %s ends as one that was not', async (_, steps) => {
    copyFileSync(recordOf(old(a)), recordOf(a))
    if (steps > 1) swap(STATE, 'now')
    if (steps > 2) rmSync(recordOf(old(a)))
    const store = opened()
    await store.look()
    expect(endState()).toEqual(expected)
    expect(store.switches(now)).toEqual([switching])
    expect(logged.mock.calls).toEqual([[LINE]])
  })

  it('two stores looking at once end in the same state', async () => {
    await Promise.all([opened().look(), opened().look()])
    expect(endState()).toEqual(expected)
    expect(logged.mock.calls.length).toBeGreaterThan(0)
    expect(logged.mock.calls.length).toBeLessThanOrEqual(2)
    for (const call of logged.mock.calls) expect(call).toEqual([LINE])
  })

  it('a folder not there at the first look keeps its id, and the look that finds it moves its record', async () => {
    writeFileSync(recordOf(old(b)), OTHER)
    renameSync(join(home, 'b'), join(home, 'b-unplugged'))
    const store = opened()
    await store.look()
    expect(id(store, 'b')).toBe(old(b))
    expect(records()).toEqual({ [`${a}.json`]: RECORD, [`${old(b)}.json`]: OTHER })
    renameSync(join(home, 'b-unplugged'), join(home, 'b'))
    await store.look()
    expect(id(store, 'b')).toBe(b)
    expect(records()).toEqual({ [`${a}.json`]: RECORD, [`${b}.json`]: OTHER })
    expect(logged.mock.calls).toEqual([['[accounts] account ids moved · 3'], ['[accounts] account ids moved · 1']])
  })

  it('store.add takes the same step', async () => {
    const store = opened()
    expect((await store.add('claude', join(home, 'a'))).id).toBe(a)
    expect(records()).toEqual({ [`${a}.json`]: RECORD })
    expect(store.switches(now)).toEqual([switching])
  })

  // A step that fails is left as it is, and the ids move all the same: a look that failed would fail at every look after,
  // and the accounts would have no list. A setup record left behind only makes that account's files read as its own.
  describe('a step that fails', () => {
    const newIds = () => [profileId('claude', 'default'), a, b]
    const noId = () => { for (const [line] of logged.mock.calls) expect(line).not.toMatch(/[0-9a-f]{16}/) }

    it('a record that is not one is left where it is, and the next look finds nothing to do', async () => {
      const bytes = Buffer.from([0xff, 0xfe, 0xfd])
      writeFileSync(recordOf(old(a)), bytes)
      const store = opened()
      await store.look()
      expect(store.list('claude').map((each) => each.id)).toEqual(newIds())
      expect(readdirSync(setups())).toEqual([`${old(a)}.json`])
      expect(readFileSync(recordOf(old(a)))).toEqual(bytes)
      expect(store.switches(now)).toEqual([switching])
      expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[accounts\] setup record not moved · \S/)], [LINE]])
      noId()
      await opened().look()
      expect(logged.mock.calls).toHaveLength(2)
    })

    it('a record that cannot be dropped is left, once it is copied', async () => {
      held.file = recordOf(old(a))
      const store = opened()
      await store.look()
      expect(store.list('claude').map((each) => each.id)).toEqual(newIds())
      expect(records()).toEqual({ [`${a}.json`]: RECORD, [`${old(a)}.json`]: RECORD })
      expect(store.switches(now)).toEqual([switching])
      expect(logged.mock.calls).toEqual([['[accounts] setup record not dropped · EPERM'], [LINE]])
    })

    it('a state that cannot be read is left, and the record moves', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      unreadable(file(STATE))
      const store = opened()
      await store.look()
      expect(store.list('claude').map((each) => each.id)).toEqual(newIds())
      expect(records()).toEqual({ [`${a}.json`]: RECORD })
      expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[accounts\] switches and events not moved · \S/)], [LINE]])
      noId()
      warn.mockRestore()
    })
  })
})

describe("an account's folder, read from the files for its sign-in", () => {
  const read = (account: string) => readAccountFolder(data, account, { home, env })

  it("is each added account's, with its engine, by the very text it was linked by", async () => {
    symlinkSync(folder('really'), join(home, 'a link'), 'junction')
    await link('codex', folder('x'))
    const store = await started('a', 'a link')
    expect(await read(id(store, 'a'))).toEqual({ engine: 'claude', home: join(home, 'a') })
    expect(await read(id(store, 'a link'))).toEqual({ engine: 'claude', home: join(home, 'a link') })
    expect(await read(id(store, 'x', 'codex'))).toEqual({ engine: 'codex', home: join(home, 'x') })
  })

  it("is none for System default, an id nobody has, and one read before any account is kept", async () => {
    expect(await read(profileId('claude', folder('a')))).toBeNull()
    const store = await started('a')
    await store.setKey(defaultId(), X)
    for (const account of [defaultId(), defaultId('codex'), 'default', keyOf(1), '']) expect(await read(account)).toBeNull()
  })

  it('is none once it is removed, until it is added again', async () => {
    const store = await started('a'), a = id(store, 'a')
    await store.remove(a)
    expect(await read(a)).toBeNull()
    await store.forget(a)
    await store.add('claude', join(home, 'a'))
    expect(await read(a)).toEqual({ engine: 'claude', home: join(home, 'a') })
  })

  // Each since the store last looked: what it kept of the folder still says that it is there.
  describe('changed since the last look', () => {
    it('is none for a folder that is gone, or a file in its place', async () => {
      const a = id(await started('a'), 'a')
      rmSync(join(home, 'a'), { recursive: true })
      expect(await read(a)).toBeNull()
      writeFileSync(join(home, 'a'), '')
      expect(await read(a)).toBeNull()
    })

    it('is none for a link that now leads to another folder', async () => {
      symlinkSync(folder('one'), join(home, 'a link'), 'junction')
      const a = id(await started('a link'), 'a link')
      unlinkSync(join(home, 'a link'))
      symlinkSync(folder('two'), join(home, 'a link'), 'junction')
      expect(await read(a)).toBeNull()
    })

    it("is none for a folder that became System default's own", async () => {
      await link('codex', folder('x'))
      const store = await started('a', 'b')
      const [a, b, x] = [id(store, 'a'), id(store, 'b'), id(store, 'x', 'codex')]
      symlinkSync(join(home, 'a'), join(home, '.claude'), 'junction')
      expect(await read(a)).toBeNull()
      environment = { CLAUDE_CONFIG_DIR: join(home, 'b'), CODEX_HOME: join(home, 'x') }
      expect([await read(b), await read(x)]).toEqual([null, null])
      expect(await read(a)).not.toBeNull()
    })

    // As a Mac has every folder of its data volume, a Windows computer its own shares, and Linux a bind mount.
    it.runIf(process.platform === 'darwin')("is none for System default's own by another path, which no link leads to", async () => {
      const other = join('/System/Volumes/Data', folder('a'))
      await link('claude', other)
      const store = await started(), account = id(store, 'a')
      expect(await read(account)).toEqual({ engine: 'claude', home: other })
      environment = { CLAUDE_CONFIG_DIR: join(home, 'a') }
      expect(await read(account)).toBeNull()
      await store.look()
      expect(store.list('claude').map((each) => each.home)).toEqual([null])
    })

    it('is none for one that is linked no more', async () => {
      const a = id(await started('a'), 'a')
      rmSync(CLAUDE_LINKED)
      expect(await read(a)).toBeNull()
    })
  })

  it("is an error while System default's own folder does not answer: it may be the same one", async () => {
    const a = id(await started('a'), 'a')
    silent.folder = folder('.claude')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const said = expect(read(a)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await vi.waitFor(() => expect([silent.looks, vi.getTimerCount()]).toEqual([1, 1]))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await said
    silent.folder = ''
    silent.answer()
    await vi.waitFor(async () => expect(await read(a)).toEqual({ engine: 'claude', home: join(home, 'a') }))
  })

  it('is none while the accounts cannot be read, and leaves their file as it is', async () => {
    const a = id(await started('a'), 'a')
    writeFileSync(file(), '{"half')
    expect(await read(a)).toBeNull()
    expect(readFileSync(file(), 'utf8')).toBe('{"half')
  })

  it('is an error while the file of the accounts cannot be read now', async () => {
    const a = id(await started('a'), 'a')
    const kept = unreadable(file())
    await expect(read(a)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    kept()
    expect(await read(a)).toEqual({ engine: 'claude', home: join(home, 'a') })
  })

  // A sign-in's screen asks every 2 s, and each question holds one of the process's few file threads.
  it('is an error after its time for a folder that does not answer, which is not asked again until it has', async () => {
    const a = id(await started('a'), 'a')
    silent.folder = join(home, 'a')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const said = expect(read(a)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await vi.waitFor(() => expect([silent.looks, vi.getTimerCount()]).toEqual([1, 1]))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await said
    await expect(read(a)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    expect(silent.looks).toBe(1)
    silent.folder = ''
    silent.answer()
    await vi.waitFor(async () => expect(await read(a)).toEqual({ engine: 'claude', home: join(home, 'a') }))
  })
})

describe('the Codex folders the person linked by hand that a start took off the list', () => {
  const LEFT = 1_789_000_000_000
  const at = (name: string): string => join(home, name)
  const left = (path: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: profileId('codex', path), engine: 'codex', home: path, real: path, made: false, key: null, keySince: LEFT, account: W,
    linked: false, there: true, removed: true, ...over,
  })
  const keep = (folders: unknown[], more: Record<string, unknown> = {}): void =>
    writeFileSync(file(), JSON.stringify({ folders, accounts: [record(W, { engine: 'codex' })], aside: [], heard: [], ...more }), { mode: 0o600 })
  const read = (): string[] => readFormerCodexHomes(data)

  // As 0.7.85 left the record: it says only that the folder was removed, and its path was on the list still.
  it('are those of an earlier release, each by its real path, whatever its record says of which folder it was', () => {
    keep([
      { id: defaultId('codex'), engine: 'codex', home: null, real: '', made: false, key: X, linked: true, there: true },
      left(at('a'), { linked: true }), left(at('way'), { real: at('b') }),
      ...['12:34', null, ''].map((removedFolder, i) => left(at(`c${i}`), { removedFolder })),
    ])
    expect(read()).toEqual([at('a'), at('b'), at('c0'), at('c1'), at('c2')])
  })

  it("are none the person removed, none Harness made, none still an account, none of Claude Code's and not System default", () => {
    keep([
      left(at('a'), { removedByPerson: true }), left(at('b'), { made: true }), left(at('c'), { removed: undefined, linked: true }),
      left(at('d'), { engine: 'claude' }), left(at('e'), { home: null }), left(at('f')),
    ])
    expect(read()).toEqual([at('f')])
  })

  it('one the person removed is one of them once an earlier release has written its record again, without that word', () => {
    const { removedByPerson: _, ...older } = left(at('a'), { removedFolder: '12:34', removedByPerson: true })
    keep([older])
    expect(read()).toEqual([at('a')])
  })

  it('are only absolute paths of at most 4096 characters with no control character, the first 256', () => {
    const longest = at('x').padEnd(4096, 'x')
    keep(['relative/a', at('b\nc'), `${longest}x`, longest].map((real) => left(at('a'), { real })))
    expect(read()).toEqual([longest])
    const many = Array.from({ length: 300 }, (_, i) => at(`h${i}`))
    keep(many.map((path) => left(path)))
    expect(read()).toEqual(many.slice(0, 256))
  })

  it('are none of a file that is not there, over 1 MiB, or no JSON, which stays where it is', () => {
    expect(read()).toEqual([])
    keep([left(at('a'))], { more: 'x'.repeat(1024 * 1024) })
    expect(read()).toEqual([])
    writeFileSync(file(), '{"half', { mode: 0o600 })
    expect(read()).toEqual([])
    expect([readFileSync(file(), 'utf8'), existsSync(`${file()}.unreadable`)]).toEqual(['{"half', false])
  })

  // Windows has no mode bits, and a link to a file needs a privilege there.
  it.skipIf(process.platform === 'win32')('are none of a file others can write, whose mode stays, nor of a link in its place', () => {
    keep([left(at('a'))])
    for (const mode of [0o660, 0o606]) {
      chmodSync(file(), mode)
      expect(read()).toEqual([])
      expect(statSync(file()).mode & 0o777).toBe(mode)
    }
    chmodSync(file(), 0o640)
    expect(read()).toEqual([at('a')])
    renameSync(file(), at('elsewhere.json'))
    symlinkSync(at('elsewhere.json'), file())
    expect(read()).toEqual([])
  })
})
