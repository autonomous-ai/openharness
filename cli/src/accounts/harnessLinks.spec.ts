import { linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readlink, realpath, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HARNESS_LINKS_LIMITS, unlinkHarnessLinks } from './harnessLinks.js'

const windows = process.platform === 'win32'
const ENTRIES = HARNESS_LINKS_LIMITS.entries
// Everything under one folder of the test's own: System default (sd), the person's folder (mine), and what else they link.
let root = '', sd = '', mine = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'harness-links-'))
  sd = join(root, 'sd')
  mine = join(root, 'mine')
  put(sd, 'projects/-Users-person-app/1.jsonl', 'one')
  put(sd, 'projects/-Users-person-app/2.jsonl', 'two')
  put(sd, 'projects/-Users-person-web/3.jsonl', 'three')
  put(sd, 'history.jsonl', '{"display":"hello"}\n')
  put(sd, 'plugins/installed_plugins.json', '{}')
  put(sd, 'plugins/cache/a.json', '{"a":1}')
  mkdirSync(mine)
})
afterEach(() => {
  HARNESS_LINKS_LIMITS.entries = ENTRIES
  rmSync(root, { recursive: true, force: true })
})

function put(folder: string, path: string, text: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
/** A link to a folder: a junction on Windows, as Harness makes them there. */
const linkFolder = (target: string, at: string): void => symlinkSync(target, at, windows ? 'junction' : 'dir')
/** Every file in [folder] and its folders, with its bytes, counted by the test itself: no link is followed. */
function files(folder: string, under = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(found, files(folder, path))
    else if (entry.isFile()) found[path] = readFileSync(join(folder, path), 'latin1')
  }
  return found
}
/** Each link at [folder]'s top, by its text. */
const links = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder)
  .filter((name) => lstatSync(join(folder, name)).isSymbolicLink()).map((name) => [name, readlinkSync(join(folder, name))]))
const fileId = (path: string): string => {
  const { dev, ino } = lstatSync(path, { bigint: true })
  return `${dev}:${ino}`
}
const codeOf = (error: unknown): unknown => (error as NodeJS.ErrnoException).code
/** Harness's links in [folder], as the history (claudeHistory.ts) and the setup (setup.ts) write them. */
function linkAsHarness(folder: string): void {
  linkFolder(join(sd, 'projects'), join(folder, 'projects'))
  symlinkSync(join(sd, 'history.jsonl'), join(folder, 'history.jsonl'), 'file')
  linkFolder(join(sd, 'plugins'), join(folder, 'plugins'))
}

it("a person's folder loses its Harness links, and the files behind them are counted equal", async () => {
  linkAsHarness(mine)
  const behind = files(sd)
  expect(Object.keys(behind)).toHaveLength(6)

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 3 })

  expect(readdirSync(mine)).toEqual([])
  expect(files(sd)).toEqual(behind)
})

it('its own link and every file stay byte-equal', async () => {
  const elsewhere = join(root, 'elsewhere')
  put(elsewhere, 'a.md', 'a')
  put(elsewhere, 'deep/b.md', 'b')
  linkFolder(elsewhere, join(mine, 'notes'))
  linkFolder(join(sd, 'projects'), join(mine, 'todos'))
  put(mine, '.claude.json', '{"oauthAccount":{}}')
  put(mine, 'history.jsonl.harness-link', '1:2\n')
  put(mine, 'projects.harness-merge/a.jsonl', 'kept')
  const before = { mine: files(mine), links: links(mine), elsewhere: files(elsewhere), sd: files(sd) }
  expect(Object.keys(before.links)).toEqual(['notes', 'todos'])

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 0 })

  expect({ mine: files(mine), links: links(mine), elsewhere: files(elsewhere), sd: files(sd) }).toEqual(before)
})

it('a hard-linked history.jsonl with System default\'s file id goes, with its record', async () => {
  const shared = join(sd, 'history.jsonl'), own = join(mine, 'history.jsonl'), record = join(mine, 'history.jsonl.harness-link')
  linkSync(shared, own)
  writeFileSync(record, `${fileId(shared)}\n`)
  const [bytes, id] = [readFileSync(shared, 'latin1'), fileId(shared)]

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 1 })

  expect(readdirSync(mine)).toEqual([])
  expect([readFileSync(shared, 'latin1'), fileId(shared)]).toEqual([bytes, id])

  // A copy with the same bytes is another file: the person's, and its record with it.
  writeFileSync(own, bytes)
  writeFileSync(record, `${id}\n`)
  const before = files(mine)

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 0 })

  expect(files(mine)).toEqual(before)
  expect([readFileSync(shared, 'latin1'), fileId(shared)]).toEqual([bytes, id])
})

it('a link to System default named by another path stays', async () => {
  const old = join(root, 'old-sd')
  put(old, 'projects/-Users-person-app/1.jsonl', 'one')
  linkFolder(join(old, 'projects'), join(mine, 'projects'))
  const before = { links: links(mine), old: files(old) }

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 0 })

  expect({ links: links(mine), old: files(old) }).toEqual(before)
})

// A junction holds a whole path, whatever it is given.
it.skipIf(windows)('a relative link text is made absolute against the folder', async () => {
  symlinkSync(join('..', 'sd', 'projects'), join(mine, 'projects'), 'dir')
  const behind = files(sd)

  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 1 })

  expect(readdirSync(mine)).toEqual([])
  expect(files(sd)).toEqual(behind)
})

// The system follows a relative text from where the link really is: from the named path it would lead elsewhere.
it.skipIf(windows)("a relative link of the person's in a folder reached through a link is read from the real folder, and stays", async () => {
  const deep = join(root, 'elsewhere', 'deep')
  mkdirSync(join(deep, 'mine'), { recursive: true })
  put(join(root, 'elsewhere'), 'sd/projects/own.jsonl', 'mine')
  symlinkSync(deep, join(root, 'named'), 'dir')
  // From root/named/mine it would be System default's projects; from where it is, it is root/elsewhere/sd/projects.
  symlinkSync(join('..', '..', 'sd', 'projects'), join(deep, 'mine', 'projects'), 'dir')
  const before = { links: links(join(deep, 'mine')), sd: files(sd) }

  expect(await unlinkHarnessLinks(join(root, 'named', 'mine'), sd)).toEqual({ unlinked: 0 })

  expect({ links: links(join(deep, 'mine')), sd: files(sd) }).toEqual(before)
})

it("System default's own folder is refused, and nothing is touched", async () => {
  const via = join(root, 'via')
  linkFolder(sd, via)
  const behind = files(sd)

  for (const [folder, systemDefault] of [[sd, sd], [via, sd], [sd, via]]) {
    const refused = await unlinkHarnessLinks(folder, systemDefault).then(() => null, codeOf)
    expect(refused).toBe('SYSTEM_DEFAULT')
  }

  expect(files(sd)).toEqual(behind)
})

// System default's own history.jsonl looks like the hard link through such a link, and another account's links like the
// person's: each is behind the link now, and neither is touched.
it.each<[string, () => string]>([
  ['System default', () => sd],
  ['a folder with Harness links', () => {
    const other = join(root, 'other')
    mkdirSync(other)
    linkAsHarness(other)
    return other
  }],
])('a folder swapped during the walk for a link to %s stops with MOVED', async (_, target) => {
  linkAsHarness(mine)
  const to = target()
  const before = { sd: files(sd), mine: links(mine), to: links(to) }
  const aside = join(root, 'mine-aside')
  const swapping = {
    lstat, readlink, realpath, unlink, rmdir,
    opendir: async (path: string) => {
      const names = await readdir(path)
      // After it is read, the folder is put aside and a link to the other takes its place.
      renameSync(mine, aside)
      linkFolder(to, mine)
      return { read: async () => names.length ? { name: names.shift()! } : null, close: async () => {} }
    },
  }

  expect(await unlinkHarnessLinks(mine, sd, swapping).then(() => null, codeOf)).toBe('MOVED')

  expect({ sd: files(sd), mine: links(aside), to: links(to) }).toEqual(before)
})

// Read in pieces: a folder of more entries than the bound is not read whole before anything goes.
it('the entry bound: a call unlinks up to it, and the next finishes', async () => {
  linkAsHarness(mine)
  const behind = files(sd)
  HARNESS_LINKS_LIMITS.entries = 2

  expect(await unlinkHarnessLinks(mine, sd).then(() => null, codeOf)).toBe('TOO_MANY_ENTRIES')
  expect(readdirSync(mine)).toHaveLength(1)
  expect(await unlinkHarnessLinks(mine, sd)).toEqual({ unlinked: 1 })

  expect(readdirSync(mine)).toEqual([])
  expect(files(sd)).toEqual(behind)
})
