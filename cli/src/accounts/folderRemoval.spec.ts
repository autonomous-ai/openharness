import { linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, opendir, readdir, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownFolder, REMOVAL_LIMITS, removeFolder, type Entries, type RemovalIo } from './folderRemoval.js'

const windows = process.platform === 'win32'
const ENTRIES = REMOVAL_LIMITS.entries
const io: RemovalIo = { platform: process.platform, lstat, opendir, realpath, unlink, rmdir, rename }
/** [names] as a folder's entries, read one at a time. */
const entriesOf = (names: string[]): Entries => ({ read: async () => names.length ? { name: names.shift()! } : null, close: async () => {} })
/** All in the test's own temp folder: `person/.claude` stands for System default, `claude-profiles/1` for the account. */
let root = '', sd = '', profiles = '', home = ''

beforeEach(() => {
  // Its real path, as ownFolder answers it: macOS's temp folder is under a link (/var).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'folder-removal-')))
  sd = join(root, 'person', '.claude')
  profiles = join(root, 'claude-profiles')
  home = join(profiles, '1')
  for (const folder of [sd, home]) mkdirSync(folder, { recursive: true })
})
afterEach(() => {
  REMOVAL_LIMITS.entries = ENTRIES
  // Takes the links in it away, never what they lead to.
  if (root) rmSync(root, { recursive: true, force: true })
})

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const linkFolder = (target: string, path: string): void => symlinkSync(target, path, windows ? 'junction' : 'dir')
const gone = (path: string): boolean => {
  try {
    lstatSync(path)
    return false
  } catch { return true }
}
/** Every file and link under [folder] by its path: a file's text, a link's own text. Read here, following no link. */
function tree(folder: string, under = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name, at = join(folder, path)
    if (entry.isSymbolicLink()) found[path] = `-> ${readlinkSync(at)}`
    else if (entry.isDirectory()) Object.assign(found, tree(folder, path))
    else found[path] = readFileSync(at, 'utf8')
  }
  return found
}
/** System default's history and setup: 3 conversations in 2 projects, a settings file and the prompts typed. */
function systemDefault(): Record<string, string> {
  put(join(sd, 'projects', '-work-app', 'a.jsonl'), '{"a":1}\n')
  put(join(sd, 'projects', '-work-app', 'b.jsonl'), '{"b":1}\n')
  put(join(sd, 'projects', '-work-site', 'c.jsonl'), '{"c":1}\n')
  put(join(sd, 'todos', 'todo.json'), '[]\n')
  put(join(sd, 'settings.json'), '{"theme":"dark"}\n')
  put(join(sd, 'history.jsonl'), '{"display":"hi"}\n')
  const files = tree(sd)
  expect(Object.keys(files)).toHaveLength(6)
  return files
}

describe('removeFolder', () => {
  it('never follows a link: the folder goes, and every file behind each link is still there', async () => {
    const before = systemDefault()
    linkFolder(join(sd, 'projects'), join(home, 'projects'))
    symlinkSync(join(sd, 'settings.json'), join(home, 'settings.json'), 'file')
    linkSync(join(sd, 'history.jsonl'), join(home, 'history.jsonl'))
    put(join(home, '.claude.json'), '{"oauthAccount":{}}\n')
    put(join(home, 'plugins', 'cache', 'plugin.json'), '{}\n')
    // Claude Code's `sessions` is its live processes, not history: it goes.
    put(join(home, 'sessions', '123.json'), '{}\n')
    put(join(home, '.harness-adding'), '')
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 2, kept: 0 })
    expect(gone(home)).toBe(true)
    expect(tree(sd)).toEqual(before)
  })

  it('a history kept apart stays, counted', async () => {
    const before = systemDefault()
    put(join(home, 'projects', '-work-app', 'own.jsonl'), '{"own":1}\n')
    put(join(home, 'projects', '-work-site', 'own.jsonl'), '{"own":2}\n')
    put(join(home, 'projects.harness-merge', '-work-app', 'a.jsonl'), '{"clash":1}\n')
    put(join(home, 'history.jsonl.harness-replaced'), '{"display":"old"}\n')
    linkFolder(join(sd, 'todos'), join(home, 'todos'))
    put(join(home, '.claude.json'), '{}\n')
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 1, kept: 3 })
    expect(tree(home)).toEqual({
      'projects/-work-app/own.jsonl': '{"own":1}\n',
      'projects/-work-site/own.jsonl': '{"own":2}\n',
      'projects.harness-merge/-work-app/a.jsonl': '{"clash":1}\n',
      'history.jsonl.harness-replaced': '{"display":"old"}\n',
    })
    expect(tree(sd)).toEqual(before)
  })

  it("a history.jsonl that is the account's own stays", async () => {
    systemDefault()
    put(join(home, 'history.jsonl'), '{"display":"own"}\n')
    put(join(home, '.claude.json'), '{}\n')
    // A hard link to System default's prompts once, whose file was put in another's place since: what it holds is its own.
    const other = join(profiles, '2')
    mkdirSync(other)
    linkSync(join(sd, 'history.jsonl'), join(other, 'history.jsonl'))
    put(join(other, 'history.jsonl.harness-link'), '1:2\n')
    put(join(sd, 'history.jsonl.new'), '{"display":"new"}\n')
    renameSync(join(sd, 'history.jsonl.new'), join(sd, 'history.jsonl'))
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 1 })
    expect(await removeFolder('claude', other)).toEqual({ unlinked: 0, kept: 1 })
    expect(tree(home)).toEqual({ 'history.jsonl': '{"display":"own"}\n' })
    expect(tree(other)).toEqual({ 'history.jsonl': '{"display":"hi"}\n' })
    expect(readFileSync(join(sd, 'history.jsonl'), 'utf8')).toBe('{"display":"new"}\n')
  })

  // The last of them has the prompts' only name, once System default's own went.
  it('a history.jsonl two accounts share: the first goes with its folder, the last one stays', async () => {
    const other = join(profiles, '2')
    put(join(home, 'history.jsonl'), '{"display":"hi"}\n')
    mkdirSync(other)
    linkSync(join(home, 'history.jsonl'), join(other, 'history.jsonl'))
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 0 })
    expect(gone(home)).toBe(true)
    expect(await removeFolder('claude', other)).toEqual({ unlinked: 0, kept: 1 })
    expect(tree(other)).toEqual({ 'history.jsonl': '{"display":"hi"}\n' })
  })

  it('a history.jsonl whose other name is one that waits beside it: that one stays', async () => {
    put(join(home, 'history.jsonl'), '{"display":"hi"}\n')
    linkSync(join(home, 'history.jsonl'), join(home, 'history.jsonl.harness-merge'))
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 1 })
    expect(tree(home)).toEqual({ 'history.jsonl.harness-merge': '{"display":"hi"}\n' })
  })

  it("on a disk that gives no count of a file's names, the account's history.jsonl stays", async () => {
    put(join(home, 'history.jsonl'), '{"display":"own"}\n')
    const noCount: RemovalIo = {
      ...io,
      lstat: async (path, options) => {
        const stats = await lstat(path, options)
        return path.endsWith('history.jsonl') ? Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as typeof stats, stats, { nlink: 0n }) : stats
      },
    }
    expect(await removeFolder('claude', home, noCount)).toEqual({ unlinked: 0, kept: 1 })
    expect(tree(home)).toEqual({ 'history.jsonl': '{"display":"own"}\n' })
  })

  // A disk mounted in the folder, by the person or the system, is none of the account's.
  it('never crosses a mount point: a folder on another disk is kept, nothing under it is unlinked or removed', async () => {
    const before = systemDefault()
    const mounted = join(home, 'mounted')
    put(join(mounted, 'deep', 'mine.md'), 'mine\n')
    linkFolder(join(sd, 'projects'), join(mounted, 'projects'))
    put(join(home, '.claude.json'), '{}\n')
    const inside = tree(mounted), changed: string[] = []
    const mount: RemovalIo = {
      ...io,
      lstat: async (path, options) => {
        const stats = await lstat(path, options)
        // By its name: the walk may name the folder another way.
        return basename(path) === 'mounted' ? Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as typeof stats, stats, { dev: stats.dev + 1n }) : stats
      },
      unlink: async (path) => { changed.push(path); return unlink(path) },
      rmdir: async (path) => { changed.push(path); return rmdir(path) },
    }
    expect(await removeFolder('claude', home, mount)).toEqual({ unlinked: 0, kept: 1 })
    expect(changed.filter((path) => path.split(sep).includes('mounted'))).toEqual([])
    expect(tree(home)).toEqual(Object.fromEntries(Object.entries(inside).map(([path, text]) => [`mounted/${path}`, text])))
    expect(tree(sd)).toEqual(before)
  })

  // `harness-kept`: the conversations its history step keeps apart as they differ from System default's (#5930).
  it('Codex keeps sessions, archived_sessions and harness-kept', async () => {
    const codex = join(root, 'codex-profiles', '1')
    put(join(codex, 'sessions', '2026', '12', '22', 'rollout-a.jsonl'), '{"a":1}\n')
    put(join(codex, 'archived_sessions', 'rollout-b.jsonl'), '{"b":1}\n')
    put(join(codex, 'harness-kept', 'sessions', '2026', '12', '22', 'rollout-c.jsonl'), '{"c":1}\n')
    put(join(codex, 'auth.json'), '{}\n')
    put(join(codex, 'config.toml'), 'model = "gpt"\n')
    expect(await removeFolder('codex', codex)).toEqual({ unlinked: 0, kept: 3 })
    expect(tree(codex)).toEqual({
      'sessions/2026/12/22/rollout-a.jsonl': '{"a":1}\n',
      'archived_sessions/rollout-b.jsonl': '{"b":1}\n',
      'harness-kept/sessions/2026/12/22/rollout-c.jsonl': '{"c":1}\n',
    })
  })

  // What a Codex wrote as its folder moved, and could not move then (#6416). As a link, on Windows, it goes as any other.
  it('Codex keeps a conversation folder that was set aside as it moved', async () => {
    const codex = join(root, 'codex-profiles', '1')
    put(join(codex, 'sessions.harness-aside', '2026', 'rollout-a.jsonl'), '{"a":1}\n')
    linkFolder(join(sd, 'projects'), join(codex, 'archived_sessions.harness-aside'))
    put(join(codex, 'auth.json'), '{}\n')
    expect(await removeFolder('codex', codex)).toEqual({ unlinked: 1, kept: 1 })
    expect(tree(codex)).toEqual({ 'sessions.harness-aside/2026/rollout-a.jsonl': '{"a":1}\n' })
  })

  it('keeps each file it is given and the folders that hold it, counted, and deletes the rest', async () => {
    const before = systemDefault()
    linkFolder(join(sd, 'projects'), join(home, 'projects'))
    put(join(home, 'notes', 'deep', 'kept.jsonl'), '{"kept":1}\n')
    put(join(home, 'notes', 'deep', 'other.json'), '{}\n')
    put(join(home, 'notes', 'gone.md'), 'gone\n')
    put(join(home, 'kept.jsonl'), '{"kept":2}\n')
    put(join(home, '.claude.json'), '{}\n')
    // Named by another way to the folder, as an agent's row may name it.
    const way = join(root, 'a way to it')
    linkFolder(home, way)
    const keep = [join(way, 'notes', 'deep', 'kept.jsonl'), join(home, 'kept.jsonl')]
    expect(await removeFolder('claude', home, io, keep)).toEqual({ unlinked: 1, kept: 2 })
    expect(tree(home)).toEqual({ 'notes/deep/kept.jsonl': '{"kept":1}\n', 'kept.jsonl': '{"kept":2}\n' })
    expect(tree(sd)).toEqual(before)
  })

  it('a file to keep through a link, outside the folder or not there is none of it, and nothing is followed', async () => {
    const before = systemDefault()
    linkFolder(join(sd, 'projects'), join(home, 'projects'))
    put(join(home, '.claude.json'), '{}\n')
    const elsewhere = join(root, 'elsewhere')
    put(join(elsewhere, 'x.jsonl'), '{"x":1}\n')
    const keep = [join(home, 'projects', '-work-app', 'a.jsonl'), join(elsewhere, 'x.jsonl'), join(home, '..', 'x.jsonl'), join(home, 'never-written.jsonl')]
    expect(await removeFolder('claude', home, io, keep)).toEqual({ unlinked: 1, kept: 0 })
    expect(gone(home)).toBe(true)
    expect(tree(sd)).toEqual(before)
    expect(tree(elsewhere)).toEqual({ 'x.jsonl': '{"x":1}\n' })
  })

  it('a folder swapped for a link during the walk stops with MOVED', async () => {
    const before = systemDefault()
    // The same names as System default's: followed, the walk would delete its files.
    const sub = join(home, 'sub')
    put(join(sub, 'settings.json'), '{"own":1}\n')
    put(join(sub, 'projects', '-work-app', 'a.jsonl'), '{"own":1}\n')
    const swapping: RemovalIo = {
      ...io,
      opendir: async (path) => {
        const names = await readdir(path)
        // By its name: the walk may name the folder another way.
        if (basename(path) === 'sub') {
          await rename(path, join(root, 'aside'))
          await symlink(sd, path, windows ? 'junction' : 'dir')
        }
        return entriesOf(names)
      },
    }
    await expect(removeFolder('claude', home, swapping)).rejects.toMatchObject({ code: 'MOVED' })
    expect(tree(sd)).toEqual(before)
  })

  // A setup step at the same time (setup.ts `replaceFolder`) puts a link to System default's folder in the place of a
  // folder it copied, by the account's path. Right after the walk's last look before a delete, that delete would go
  // through the link. The walk is on the folder's private name, which no other writer knows.
  it("a folder on the way swapped for a link to System default's right after the walk's look: nothing of System default goes", async () => {
    put(join(sd, 'skills', 'a', 'SKILL.md'), 'theirs\n')
    const before = tree(sd)
    put(join(home, 'skills', 'a', 'SKILL.md'), 'copied\n')
    put(join(home, '.claude.json'), '{}\n')
    let last = '', swapped = false
    const racing: RemovalIo = {
      ...io,
      lstat: async (path, options) => {
        const stats = await lstat(path, options)
        // The look at the folder that holds the file, right after the file's own: the file's delete is next.
        if (!swapped && last.endsWith(join('skills', 'a', 'SKILL.md')) && path === dirname(last)) {
          swapped = true
          try {
            renameSync(join(home, 'skills'), join(root, 'aside'))
            linkFolder(join(sd, 'skills'), join(home, 'skills'))
          } catch { /* nothing at the account's path to swap */ }
        }
        last = path
        return stats
      },
    }
    const walked = await removeFolder('claude', home, racing).catch((error: NodeJS.ErrnoException) => error.code)
    expect(tree(sd)).toEqual(before)
    expect([swapped, walked, gone(home)]).toEqual([true, { unlinked: 0, kept: 0 }, true])
  })

  // A start finds a walk cut short by that name, and the path the folder had by what it carries (folders.ts `finishRemovals`).
  it("the private name carries the folder's own name", async () => {
    put(join(home, '.claude.json'), '{}\n')
    const names: string[] = []
    const noting: RemovalIo = { ...io, rename: async (from, to) => { names.push(basename(to)); await rename(from, to) } }
    expect(await removeFolder('claude', home, noting)).toEqual({ unlinked: 0, kept: 0 })
    expect(names).toEqual([expect.stringMatching(new RegExp(`^\\.removing-${basename(home)}-[0-9a-f]{16}$`))])
  })

  // Moved to its private name first: a rename the system refuses stops the walk before anything goes.
  it('a folder that cannot take its private name stops with the reason, and nothing in it goes', async () => {
    put(join(home, '.claude.json'), '{}\n')
    const before = tree(home)
    const refusing: RemovalIo = { ...io, rename: async () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }) } }
    await expect(removeFolder('claude', home, refusing)).rejects.toMatchObject({ code: 'EXDEV' })
    expect([tree(home), readdirSync(profiles)]).toEqual([before, ['1']])
  })

  // What stays is where it was, for the agents left on the account; a walk that stopped leaves the folder where a second
  // finds it.
  it('the folder is back at its path when something stays, and when the walk stops', async () => {
    put(join(home, 'projects', '-work-app', 'own.jsonl'), '{"own":1}\n')
    put(join(home, '.claude.json'), '{}\n')
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 1 })
    expect([tree(home), readdirSync(profiles)]).toEqual([{ 'projects/-work-app/own.jsonl': '{"own":1}\n' }, ['1']])
    put(join(home, 'a.json'), '{}\n')
    const failing: RemovalIo = { ...io, unlink: async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) } }
    await expect(removeFolder('claude', home, failing)).rejects.toMatchObject({ code: 'EIO' })
    expect(readdirSync(profiles)).toEqual(['1'])
  })

  // Put there during the walk, it is the person's: a rename goes over an empty folder on a Mac or Linux.
  it.each<[string, Record<string, string>, boolean]>([
    ['an empty one, after a walk that keeps something', {}, false], ['one with a file, after the same', { 'new.md': 'New.' }, false],
    ['an empty one, after a walk that stops', {}, true],
  ])('a folder put at the path meanwhile is left as it is: %s', async (_, put_, stops) => {
    put(join(home, 'projects', '-work-app', 'own.jsonl'), '{"own":1}\n')
    put(join(home, '.claude.json'), '{}\n')
    let there = false
    const meanwhile: RemovalIo = { ...io, unlink: async (path) => {
      if (!there) {
        there = true
        mkdirSync(home)
        for (const [name, text] of Object.entries(put_)) put(join(home, name), text)
      }
      if (stops) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      await unlink(path)
    } }
    await expect(removeFolder('claude', home, meanwhile)).rejects.toMatchObject({ code: stops ? 'EIO' : 'EEXIST' })
    const [aside] = readdirSync(profiles).filter((name) => name !== '1')
    expect([tree(home), tree(join(profiles, aside!))['projects/-work-app/own.jsonl']]).toEqual([put_, '{"own":1}\n'])
  })

  it('the entry bound stops the walk, and a second walk goes on', async () => {
    // 4 in each folder: only a bound on the whole walk is reached.
    for (const folder of ['a', 'b']) for (let n = 0; n < 4; n++) put(join(home, folder, `${n}.json`), '{}\n')
    REMOVAL_LIMITS.entries = 5
    await expect(removeFolder('claude', home)).rejects.toMatchObject({ code: 'TOO_MANY_ENTRIES' })
    REMOVAL_LIMITS.entries = ENTRIES
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 0 })
    expect(gone(home)).toBe(true)
  })

  // Read in pieces: a folder of more entries than the bound is not read whole before anything goes.
  it('one folder past the entry bound: a walk removes up to it, and the next finishes', async () => {
    for (let n = 0; n < 8; n++) put(join(home, `${n}.json`), '{}\n')
    REMOVAL_LIMITS.entries = 5
    await expect(removeFolder('claude', home)).rejects.toMatchObject({ code: 'TOO_MANY_ENTRIES' })
    expect(readdirSync(home)).toHaveLength(3)
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 0 })
    expect(gone(home)).toBe(true)
  })

  // Windows keeps a file another process has open until it closes it, though it is deleted: its folder is not empty for
  // that moment. Elsewhere a folder that is not empty is no wait.
  // On Windows: `sub` three times, then the account's folder once.
  it.each<[NodeJS.Platform, number]>([['win32', 4], ['darwin', 1]])('%s: a folder not empty as it goes is asked %i times in all', async (platform, tries) => {
    put(join(home, 'sub', 'a.json'), '{}\n')
    let asked = 0
    const pending: RemovalIo = {
      ...io, platform,
      rmdir: async (path) => {
        if (++asked < 3) throw Object.assign(new Error('ENOTEMPTY'), { code: 'ENOTEMPTY' })
        return rmdir(path)
      },
    }
    const walked = removeFolder('claude', home, pending)
    if (platform === 'win32') expect(await walked).toEqual({ unlinked: 0, kept: 0 })
    else await expect(walked).rejects.toMatchObject({ code: 'ENOTEMPTY' })
    expect(asked).toBe(tries)
  })

  it('a takeAway cut short is still one being added', async () => {
    put(join(home, '.harness-adding'), '')
    for (const name of ['a.json', 'b.json', 'c.json']) put(join(home, name), '{}\n')
    let unlinks = 0
    const failing: RemovalIo = {
      ...io,
      // The mark first, as a walk in name order would meet it.
      opendir: async (path) => entriesOf((await readdir(path)).sort()),
      unlink: async (path) => {
        if (++unlinks === 2) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return unlink(path)
      },
    }
    await expect(removeFolder('claude', home, failing)).rejects.toMatchObject({ code: 'EIO' })
    expect(gone(join(home, '.harness-adding'))).toBe(false)
    expect(await removeFolder('claude', home)).toEqual({ unlinked: 0, kept: 0 })
    expect(gone(home)).toBe(true)
  })
})

describe('ownFolder', () => {
  it("refuses what Harness didn't make, and touches nothing", async () => {
    const places = { profiles, systemDefault: sd }
    put(join(home, '.claude.json'), '{}\n')
    const elsewhere = join(root, 'elsewhere')
    put(join(elsewhere, 'notes.md'), 'mine\n')
    // A link put in its place, to a folder elsewhere or to the one beside it.
    const linked = join(profiles, '2'), beside = join(profiles, '4')
    linkFolder(elsewhere, linked)
    linkFolder(home, beside)
    const deeper = join(home, 'nested')
    put(join(deeper, 'x.json'), '{}\n')
    // System default's own folder, placed under claude-profiles.
    const standard = join(profiles, '3')
    put(join(standard, '.claude.json'), '{}\n')
    const before = tree(root)
    expect(await ownFolder({ engine: 'claude', home, made: false }, places)).toBeNull()
    expect(await ownFolder({ engine: 'claude', home: linked, made: true }, places)).toBeNull()
    expect(await ownFolder({ engine: 'claude', home: beside, made: true }, places)).toBeNull()
    // With a separator at its end, a look at the path follows its last name's link: the link is looked at itself.
    expect(await ownFolder({ engine: 'claude', home: beside + sep, made: true }, places)).toBeNull()
    expect(await ownFolder({ engine: 'claude', home: deeper, made: true }, places)).toBeNull()
    expect(await ownFolder({ engine: 'claude', home: standard, made: true }, { profiles, systemDefault: standard })).toBeNull()
    expect(tree(root)).toEqual(before)
    expect(await ownFolder({ engine: 'claude', home, made: true }, places)).toBe(home)
  })
})
