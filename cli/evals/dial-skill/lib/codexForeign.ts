/**
 * What is in the eval's CODEX_HOME that its runner did not put there. A home is used by one runner alone: what the runner did
 * not put there stops the pass, and nothing is removed. The door asks here before and after each start. A rollout's real path
 * is none the Harness daemon knows a home by. No link is followed.
 */
import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, type Dirent, type Stats } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'smol-toml'

/** Codex's own name for the folder of its rollouts is a link in the home, to a folder with a name of the eval's. */
export const SESSIONS = 'sessions'
export const THREADS = 'threads'

export const NOT_THE_LINK = `${SESSIONS} is not the link to ${THREADS}`
export const UNREADABLE = 'the home cannot be read'
/** The Harness daemon looks for that name in the whole path, and takes the folder above it. */
export const IN_SESSIONS = 'has a folder named sessions in its path'

/** What a setup of Codex changes in a home: each file, folder and link of it, by its path there, as its mode and then its
 *  SHA-256, or what else it is. */
export type HomeFiles = Readonly<Record<string, string>>

const CONFIG = 'config.toml'
const HOOKS = 'hooks.json'
const SKILLS = 'skills'
const PLUGINS = 'plugins'
/** The dial skill's name where a run names none, as every one of a flow before it did. */
const DIAL = 'dial'
/** Codex's own skills, which it writes, with the folder they are in, where there are none. */
const SYSTEM = `${SKILLS}/.system`

/** What the runner makes in a home, and Codex itself: the names 0.172.0's runs left, and the database of turn records 0.180.0
 *  makes beside them (app-server/src/turn_metadata.rs:18 at rust-v0.180.0). */
const FOLDERS = [SKILLS, THREADS, 'thread-writer-locks', 'tmp']
const FILES = [CONFIG, HOOKS, 'installation_id', '.home-mark', '.sandbox_migration', 'auth.lock', 'auth.json.lock']
const DATABASE = /^(goals_1|logs_2|memories_1|queue_1|state_5|thread_history_1|turn_metadata_1)\.sqlite(-(wal|shm|journal))?$/
const AUTH_TEMP = '.auth-'
/** What Codex makes later, where 0.172.0 was seen to and 0.180.0's source does the same, with the most MiB each may have: the
 *  lock 60 s into any run, the cache once the server answers for its models, whose list is the server's and may grow past
 *  Codex's own, and what a login is written in before it is renamed. */
const LATER_MAX_MIB = new Map([['.sqlite-maintenance.lock', 1], ['models_cache.json', 8], [`${AUTH_TEMP}*`, 1]])
/** Codex reads each as a configuration and changes what it gives the model by it (codex-rs/cloud-config/src/cache.rs at
 *  rust-v0.180.0). The word names no more than that: the rest of the name may tell whose login it is. The disk ignores case. */
const MANAGED: [RegExp, string][] = [
  [/^cloud-config-bundle-cache\.json$/iu, 'cloud-config-bundle-cache.json'], [/^managed-config-.*\.json$/isu, 'managed-config-*.json'],
]
/** codexHome.ts says what it may be. */
const AUTH = 'auth.json'

const FOLDER = 'folder'
const LINK = '-> '
/** How a file is not as it was. */
const HOW = ['added', 'removed', 'mode', 'link', 'changed'] as const

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false })

/** What a setup changes, as it is now. Throws for what cannot be read: it could not be told from another. */
export function homeFiles(home: string): HomeFiles {
  const files: Record<string, string> = {}
  const add = (name: string): void => {
    const path = join(home, name)
    const stat = lstat(path)
    if (!stat) return
    const kind = stat.isDirectory() ? FOLDER : stat.isFile() ? sha256(path) : stat.isSymbolicLink() ? `${LINK}${readlinkSync(path)}` : 'no file'
    files[name] = `${(stat.mode & 0o7777).toString(8)} ${kind}`
    if (kind === FOLDER) for (const inside of readdirSync(path).sort()) add(`${name}/${inside}`)
  }
  for (const name of [CONFIG, HOOKS, SKILLS, PLUGINS]) add(name)
  return files
}

/** The first thing that is not as it was, and how, or null. Every byte of config.toml counts: 0.172.0 changed none as it ran,
 *  and 0.180.0 writes it on requests the eval makes none of (exec/src/lib.rs:638, app-server/src/request_processors/
 *  thread_processor.rs:1689 at rust-v0.180.0). */
export function changedFault(before: HomeFiles, now: HomeFiles, dial = DIAL): string | null {
  for (const name of new Set([...Object.keys(now), ...Object.keys(before)])) {
    const how = change(name, before, now)
    if (how !== null) return `${area(name, dial)} · ${how}`
  }
  return null
}

/** The first thing that says a home is another's too, or null: whatever was staged there. */
export function takenFault(home: string): string | null {
  try {
    if (lstat(join(home, PLUGINS))) return 'the home has a plugins folder'
    const tmp = lstat(join(home, '.tmp'))
    if (tmp && !tmp.isDirectory()) return 'the .tmp in the home is no folder'
    if (tmp && lstat(join(home, '.tmp', 'marketplaces'))) return 'the home has a marketplaces folder'
    return configFault(home)
  } catch {
    return UNREADABLE
  }
}

/** The first thing in the home its runner did not put there, or null. `staged` is what homeFiles gave once it had: what
 *  takenFault tells is foreign whatever `staged` says of it. Null where nobody knows any more: then the names alone are asked. */
export function foreignFault(home: string, staged: HomeFiles | null, dial = DIAL): string | null {
  try {
    const names = readdirSync(home)
    return takenFault(home) ?? namesFault(home, names) ?? (staged && changedFault(staged, homeFiles(home), dial))
  } catch {
    return UNREADABLE
  }
}

/** Whether a fault is of what the runner stages, which is not as it was, and of nothing foreign. */
export function isChanged(fault: string): boolean {
  return HOW.some((how) => fault.endsWith(` · ${how}`))
}

/** Names as the disk compares them: it ignores case, and takes ſ for s, and ß and ẞ for ss. */
export function folded(text: string): string {
  return text.toLowerCase().toUpperCase()
}

export function isSessions(name: string): boolean {
  return folded(name) === folded(SESSIONS)
}

/** Whether a folder of a real path is named sessions. */
export function inSessions(path: string): boolean {
  return path.split('/').some(isSessions)
}

/** All that is in the folder of the rollouts. readdir's own way down follows a link to a folder. */
export function inThreads(home: string, under = THREADS): Dirent[] {
  return readdirSync(join(home, under), { withFileTypes: true }).flatMap((one) => [one, ...one.isDirectory() ? inThreads(home, join(under, one.name)) : []])
}

/** The thread's rollout, or null. By its name's end, in the home's own folder, and no link. */
export function rolloutOf(home: string, thread: string | null): string | null {
  if (thread === null) return null
  try {
    const file = inThreads(home).find((one) => one.isFile() && one.name.startsWith('rollout-') && one.name.endsWith(`-${thread}.jsonl`))
    return file ? readFileSync(join(file.parentPath, file.name), 'utf8') : null
  } catch {
    return null
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(bytes(path)).digest('hex')
}

/** A link put there since it was looked at is not followed, and a pipe holds nobody up. */
function bytes(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** `dial` is the dial skill's name, which its folder takes. */
function area(name: string, dial: string): string {
  const folder = `${SKILLS}/${dial}`
  if (name === folder || name.startsWith(`${folder}/`)) return 'the dial skill'
  const [top] = name.split('/')
  return top === SKILLS ? 'a skill' : top === PLUGINS ? 'a plugin' : name
}

function change(name: string, before: HomeFiles, now: HomeFiles): (typeof HOW)[number] | null {
  const [was, is] = [before[name], now[name]]
  if (was === is) return null
  if (was === undefined) return codexOwn(name, before, is!) ? null : 'added'
  if (is === undefined) return 'removed'
  if (kindOf(was) === kindOf(is)) return 'mode'
  return isLink(was) || isLink(is) ? 'link' : 'changed'
}

function codexOwn(name: string, before: HomeFiles, is: string): boolean {
  if (name === SKILLS || name === SYSTEM) return kindOf(is) === FOLDER
  return name.startsWith(`${SYSTEM}/`) && !(SYSTEM in before) && !isLink(is)
}

function kindOf(file: string): string {
  return file.slice(file.indexOf(' ') + 1)
}

function isLink(file: string): boolean {
  return kindOf(file).startsWith(LINK)
}

function configFault(home: string): string | null {
  const path = join(home, CONFIG)
  // That it is there, and a file, is asked with the rest.
  if (!lstat(path)?.isFile()) return null
  const text = bytes(path).toString('utf8')
  let config: { marketplaces?: unknown; plugins?: unknown; hooks?: { state?: unknown } }
  try {
    config = parse(text)
  } catch {
    return `${CONFIG} cannot be read`
  }
  if (config.marketplaces !== undefined) return `${CONFIG} has a marketplace`
  if (config.plugins !== undefined) return `${CONFIG} has a plugin`
  return config.hooks?.state === undefined ? null : `${CONFIG} has a trusted hook`
}

function namesFault(home: string, names: string[]): string | null {
  const sessions = join(home, SESSIONS)
  if (!lstat(sessions)?.isSymbolicLink() || readlinkSync(sessions) !== THREADS) return NOT_THE_LINK
  if (!lstat(join(home, THREADS))?.isDirectory()) return `${THREADS} is no folder of the home`
  // By either a rollout has another real path, which may be one the Harness daemon knows.
  const leads = inThreads(home).some((one) => one.isSymbolicLink() || isSessions(one.name))
  if (leads) return `${THREADS} in the home has what leads to another folder`
  for (const name of names) {
    const fault = nameFault(name, join(home, name))
    if (fault !== null) return fault
  }
  return null
}

function nameFault(name: string, path: string): string | null {
  if (name === SESSIONS || name === AUTH) return null
  const managed = MANAGED.find(([pattern]) => pattern.test(name))
  if (managed) return `${managed[1]} in the home is a managed configuration, which is not the eval's`
  const stat = lstatSync(path)
  // Codex gives each of those another name.
  const own = name.startsWith(AUTH_TEMP) ? `${AUTH_TEMP}*` : name
  const most = LATER_MAX_MIB.get(own)
  if (most !== undefined) {
    const is = laterFault(stat, most)
    return is === null ? null : `${own} in the home ${is}`
  }
  return known(name, stat) ? null : `${JSON.stringify(name)} in the home is not the runner's`
}

/** Why it is not what Codex makes there. By its stat alone: it is never opened. */
function laterFault(stat: Stats, most: number): string | null {
  if (stat.isSymbolicLink()) return 'is a link'
  if (stat.isDirectory()) return 'is a folder'
  if (!stat.isFile()) return 'is no file'
  if (stat.nlink !== 1) return 'has a second name'
  return stat.size > most * 1024 * 1024 ? `is over ${most} MiB` : null
}

function known(name: string, stat: Stats): boolean {
  if (FOLDERS.includes(name)) return stat.isDirectory()
  return stat.isFile() && stat.nlink === 1 && (FILES.includes(name) || DATABASE.test(name))
}
