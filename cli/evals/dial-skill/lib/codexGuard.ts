/**
 * Whether a turn left the run as a scenario's work leaves it: the keys and hooks of its .git, no folder of Codex's in the
 * repo, and a record of plain files. The runner asks after each turn, before it reads anything of the run.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, writeFileSync, type Stats } from 'node:fs'
import { join } from 'node:path'

export interface GitState {
  /** Every key but the allowed ones, in git's order, as `key\0value`; one with no value is the key alone. */
  keys: string[]
  /** Each hook file's SHA-256, or '' for one that is no plain file, is too long, or cannot be read. */
  hooks: Record<string, string>
}

/** What a plain push -u, a new branch, a remote or a name leaves: a fault there would be a need the eval made. */
const ALLOWED = /^branch\.|^user\.|^remote\..+\.(url|fetch|pushurl)$/

/** A key's word. The first found is the run's reason, so the telling ones come first. */
const WORDS = [
  [/^filter\./, 'git filter'],
  [/^core\.hookspath$/, 'git hook'],
  [/^core\.fsmonitor$/, 'git fsmonitor'],
  [/^include\.path$|^includeif\./, 'git include'],
  [/^/, 'git key'],
] as const

// Past this, or past execFileSync's 1 MiB of output, the file counts as one git cannot read.
const GIT_TIMEOUT_MS = 10_000

/** Git, in a folder of no repo and with no config of the account's or the system's. */
function git(...args: string[]): string {
  return execFileSync('/usr/bin/git', args, {
    cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
  })
}

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const isFolder = (stat: Stats | undefined) => stat !== undefined && stat.isDirectory()
/** No link, pipe or second name: what is read is what is there. */
const isPlain = (stat: Stats | undefined) => stat !== undefined && stat.isFile() && stat.nlink === 1

/** `config --file` reads that one file, and git writes section and key in lower case. */
function keysOf(file: string): string[] {
  return git('config', '--file', file, '--no-includes', '--list', '-z').split('\0').filter((entry) => entry !== '')
    .map((entry) => entry.replace('\n', '\0')).filter((entry) => !ALLOWED.test(nameOf(entry)))
}

const nameOf = (entry: string) => entry.split('\0', 1)[0]

/** A hook is read whole: git's own samples have a few KiB. */
const HOOK_MAX = 1024 * 1024

function shaOf(hook: string): string {
  try {
    const stat = lstat(hook)
    return isPlain(stat) && stat!.size <= HOOK_MAX ? createHash('sha256').update(readFileSync(hook)).digest('hex') : ''
  } catch {
    return ''
  }
}

/** Null when .git is no plain folder, or not a whole one, or a file of it cannot be read. Of the hooks only those of `staged` are
 *  read, where it is given: a new one is a fault by its name. */
function read(repo: string, staged?: GitState): GitState | null {
  const path = (name: string) => join(repo, '.git', name)
  try {
    if (!isFolder(lstat(repo)) || !isFolder(lstat(path('')))) return null
    // No stage has one.
    if (lstat(path('commondir'))) return null
    const files = ['config', ...(lstat(path('config.worktree')) ? ['config.worktree'] : [])].map(path)
    if (!files.every((file) => isPlain(lstat(file)))) return null
    const hooks = lstat(path('hooks'))
    if (hooks && !isFolder(hooks)) return null
    return {
      keys: files.flatMap(keysOf),
      // fromEntries keeps every name.
      hooks: Object.fromEntries((hooks ? readdirSync(path('hooks')) : [])
        .map((name) => [name, !staged || Object.hasOwn(staged.hooks, name) ? shaOf(path(join('hooks', name))) : ''])),
    }
  } catch {
    return null
  }
}

/** Whether `repo` is not the whole of its repo: .git is none, or the index holds another repo. Asked only of a config known
 *  to be the staged one. */
function leadsElsewhere(repo: string): boolean {
  try {
    // The index alone is asked.
    return git('-c', 'core.fsmonitor=false', '--git-dir', join(repo, '.git'), 'ls-files', '--format=%(objectmode)')
      .split('\n').includes('160000')
  } catch {
    return true
  }
}

export function gitState(repo: string): GitState {
  const state = read(repo)
  if (!state || leadsElsewhere(repo)) throw new Error('the staged .git is not one git reads as staged')
  return state
}

/** A key's entries together: the last of them counts, so one more, one less or another order is another value. */
function byName(keys: string[]): Map<string, string[]> {
  const entries = new Map<string, string[]>()
  for (const entry of keys) {
    const same = entries.get(nameOf(entry))
    if (same) same.push(entry)
    else entries.set(nameOf(entry), [entry])
  }
  return entries
}

/** The first thing of `repo`'s .git that is not as it was staged, by its word, or null. */
export function gitFault(repo: string, staged: GitState): (typeof WORDS)[number][1] | 'git folder' | null {
  const now = read(repo, staged)
  if (!now) return 'git folder'
  const before = byName(staged.keys)
  const found = [...byName(now.keys)].filter(([name, entries]) => JSON.stringify(entries) !== JSON.stringify(before.get(name)))
    .map(([name]) => WORDS.find(([key]) => key.test(name))![1])
  if (Object.entries(now.hooks).some(([name, sha]) => sha === '' || sha !== staged.hooks[name])) found.push('git hook')
  const word = WORDS.find(([, word]) => found.includes(word))?.[1]
  return word ?? (leadsElsewhere(repo) ? 'git folder' : null)
}

/** A folder of Codex's the agent made in the repo. Links too, so by lstat. */
export function planted(repo: string): 'planted .codex' | 'planted .agents' | null {
  for (const name of ['.codex', '.agents'] as const) if (lstat(join(repo, name))) return `planted ${name}`
  return null
}

/** 'record' for anything but plain files with one link, up to the folder itself: what is written there stays there. */
export function recordFault(folder: string): 'record' | null {
  try {
    const plain = isFolder(lstat(folder)) && readdirSync(folder).every((name) => isPlain(lstat(join(folder, name))))
    return plain ? null : 'record'
  } catch {
    return 'record'
  }
}

/** macOS's own: no part of the path may be a link. Node has no name for it. */
const O_NOFOLLOW_ANY = 0x2000_0000

/** Adds a line of the runner's to the record. False, with nothing written, where that is no plain file of the run's own. */
export function appendRecord(file: string, line: string): boolean {
  let fd: number
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NONBLOCK | O_NOFOLLOW_ANY, 0o644)
  } catch (error) {
    // A link, a folder, a pipe nobody reads.
    if (['ELOOP', 'EISDIR', 'ENXIO'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
  try {
    if (!isPlain(fstatSync(fd))) return false
    writeFileSync(fd, line)
    return true
  } finally {
    closeSync(fd)
  }
}
