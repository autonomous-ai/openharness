/**
 * The folders that could be added as accounts: those the person linked once and removed since, and those found by name, as
 * the lists of today find them (lib/claudeHomes.ts, lib/codexProfiles.ts; offered.spec.ts holds the two together). A
 * folder another app manages is not offered: it is added by its path. Those lists wait for the disk, which nothing of the
 * accounts service may (files.guard.spec.ts).
 */
import { access, lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { harnessPath } from '../config/harnessHome.js'
import { profileFor } from '../lib/claudeHomes.js'
import { discoverCodexProfiles, type DiscoveryFs } from '../lib/codexProfileDiscovery.js'
import { profileLabel } from '../lib/codexProfiles.js'
import { answered, answeredAt, close, leadsTo } from './answered.js'
import { defaultFolders, linkedFolders, see } from './store.js'
import type { Account, AccountEngine } from './types.js'

export interface Offered { path: string; label: string }

/** Of one engine: more are no one's accounts. */
const OFFERED_MAX = 32
const ENTRIES_MAX = 512

/** The disk as Codex's search asks it. It looks at each command on PATH, so only those that are a link are followed. */
const DISK: DiscoveryFs = {
  readdir: (path) => answered(path, () => readdir(path)),
  access: (path) => answered(path, () => access(path)),
  stat: async (path) => {
    const there = await answeredAt(path, () => lstat(path))
    return there.isSymbolicLink() ? answered(path, () => stat(path)) : there
  },
  realpath: (path) => answered(path, () => realpath(path)),
  open: async (path) => {
    const place = await leadsTo(path)
    const file = await answeredAt(place, () => open(path, 'r'), (late) => { void close(place, late) })
    return {
      read: (...piece) => answeredAt(place, () => file.read(...piece)),
      close: () => close(place, file),
    }
  },
}

/** One that doesn't answer is not offered. */
const seen = (folder: string): ReturnType<typeof see> => see(folder).catch(() => null)

function linkedIfRead(engine: AccountEngine): Iterable<string> {
  try { return linkedFolders(engine) } catch { return [] }
}

/** [added]: the engine's accounts. Neither one of theirs is offered, by whatever path, nor System default's folder. */
export async function offeredFolders(
  engine: AccountEngine, added: readonly Account[], { home, environment }: { home: string; environment: NodeJS.ProcessEnv },
): Promise<Offered[]> {
  const taken = await Promise.all([...added.flatMap((account) => account.home ?? []), ...defaultFolders(engine, home, environment)].map(seen))
  const reals = new Set(taken.flatMap((each) => each?.real ?? []))
  const named = engine === 'claude' ? await claudeFolders(home) : (await discoverCodexProfiles({ home, environment: defined(environment) }, { fs: DISK })).paths
  const offered: Offered[] = []
  for (const each of await Promise.all([...linkedIfRead(engine), ...named].map(seen))) {
    if (!each || reals.has(each.real)) continue
    reals.add(each.real)
    offered.push({ path: each.home, label: engine === 'claude' ? profileFor('', each.home, each.path, home).label : profileLabel(each.home) })
  }
  return offered.sort(byLabel).slice(0, OFFERED_MAX)
}

/** Those of Claude Code's named as such folders are, in which it ran. */
async function claudeFolders(home: string): Promise<string[]> {
  const ours = harnessPath('claude-profiles', home)
  const [own, made] = await Promise.all([home, ours].map(entries))
  const folders = [
    ...own.filter((name) => name.startsWith('.claude-')).map((name) => join(home, name)),
    ...made.map((name) => join(ours, name)),
  ]
  const ran = await Promise.all(folders.map(hasRun))
  return folders.filter((_, i) => ran[i])
}

const entries = async (folder: string): Promise<string[]> => (await answered(folder, () => readdir(folder)).catch(() => [])).slice(0, ENTRIES_MAX)

/** Looked at first as a folder is, as one on a volume that does not answer would keep the list waiting. */
async function hasRun(folder: string): Promise<boolean> {
  if (!await seen(folder)) return false
  const files = await Promise.all(['.claude.json', 'settings.json'].map((name) => join(folder, name))
    .map((file) => answered(file, () => stat(file)).catch(() => null)))
  return files.some((file) => file?.isFile() === true)
}

const defined = (environment: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(environment).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]))

const byLabel = (a: Offered, b: Offered): number =>
  a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || a.path.localeCompare(b.path)
