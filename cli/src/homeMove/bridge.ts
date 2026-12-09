/**
 * The bridge (docs/plans/2026-11-18-linux-xdg-paths-design.md, The bridge): after the move ~/.harness holds a link per moved
 * entry, so an old session's paths land in their new place. What a link cannot give an old reader is put here: the entries
 * it refuses as a link are real folders, and a socket it looks for where the socket no longer is gets a hard link there.
 * It imports nothing that resolves a path: its caller hands it what to serve, and the route record's writer.
 */
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { removeQuietly } from '../lib/removePath.js'

export const BRIDGE_FILE = 'bridge.json'
/** The entries the bridge keeps as real folders, because an old reader refuses a link there. */
export const REAL_ENTRIES = ['hook-routes', 'connections'] as const

/** A boot of this computer (/proc/sys/kernel/random/boot_id) and how long it had run at the move, in seconds. */
export interface Boot { id: string; uptime: number }

/**
 * `newTag`: the tag the move gave its daemon's panes. `boot`: the boot the move ran in, and the move's time on its clock;
 * none where /proc has none, as no move is. A record from before also holds `movedAt`, `oldTag` and `panes`, which
 * nothing reads.
 */
export interface BridgeRecord { version: 1; oldHome: string; oldDataDir: string; newTag: string; boot?: Boot }

/**
 * What the bridge serves, from the daemon's own paths. `routes`: its data folder and port. `sockets`: each socket an old
 * client looks for, by the folder it names (`oldFolder`), with the folder the socket is in now. `files`: what the real
 * `connections` holds for an old agent's MCP shim, by its name there. `runtime`: the account's runtime folder's short
 * root (lib/localSocket.ts runtimeShortRoot), where today's hook script looks for an old folder's socket too; null when
 * the account has none.
 */
export interface Served {
  routes: { dataDir: string; port: number }
  sockets: { oldFolder: string; folder: string; name: string }[]
  files: { from: string; name: string }[]
  runtime: string | null
}

/** sockaddr_un's room, as lib/localSocket.ts MAX_SOCKET_PATH_BYTES counts it. */
const MAX_SOCKET_PATH_BYTES = 96

export function readBridge(stateRoot: string): BridgeRecord | null {
  let text: string
  try {
    text = readFileSync(join(stateRoot, BRIDGE_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return JSON.parse(text) as BridgeRecord
}

const readText = (path: string): string => readFileSync(path, 'utf8')

/**
 * Whole or not at all, and owner only: it names the old home. With the boot it is written in, read from /proc through
 * [read], and the move's time on that boot's clock, the one /proc start times count on, which no step of the wall clock
 * moves: [movedAt] (procNow's) less the boot's time, as procNow added them, in the hundredths /proc counts. One move is
 * written the same, however late.
 */
export function writeBridge(stateRoot: string, record: Omit<BridgeRecord, 'boot'>, movedAt: number, read: (path: string) => string = readText): void {
  const id = bootId(read)
  const boot = id === null ? null : { id, uptime: Math.round((movedAt - bootedAt(read)) * 100) / 100 }
  const file = join(stateRoot, BRIDGE_FILE), temporary = `${file}.${process.pid}.tmp`
  // Removed only once opened here: what else is at its name, a folder, is not this write's.
  let opened = false
  try {
    const fd = openSync(temporary, 'w', 0o600)
    opened = true
    try { writeFileSync(fd, `${JSON.stringify(boot ? { ...record, boot } : record)}\n`) } finally { closeSync(fd) }
    renameSync(temporary, file)
  } finally {
    if (opened) removeQuietly(temporary)
  }
}

/** This boot's id; null where /proc has none, off Linux, where nothing moves. */
export function bootId(read: (path: string) => string = readText): string | null {
  let id: string
  try {
    id = read('/proc/sys/kernel/random/boot_id').trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!id) throw new Error('/proc gives no boot id')
  return id
}

/** When this boot started, in seconds since the epoch: btime of /proc/stat, which a step of the wall clock moves. */
function bootedAt(read: (path: string) => string): number {
  const btime = Number(/^btime (\d+)$/m.exec(read('/proc/stat'))?.[1])
  if (!Number.isFinite(btime)) throw new Error('/proc gives no boot time')
  return btime
}

/** The move's time in seconds since the epoch, as /proc reckons it: btime of /proc/stat plus /proc/uptime. */
export function procNow(read: (path: string) => string = readText): number {
  const now = bootedAt(read) + Number.parseFloat(read('/proc/uptime'))
  if (!Number.isFinite(now)) throw new Error('/proc gives no uptime')
  return now
}

export function makeRealFolders(legacy: string): void {
  for (const name of REAL_ENTRIES) {
    const path = join(legacy, name)
    if (lstatOrNull(path)?.isSymbolicLink()) unlinkSync(path)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    chmodSync(path, 0o700)
  }
}

/** Put in the bridge what a link cannot give; returns what it could not link. */
export function serveOldPaths(bridge: BridgeRecord, served: Served, publish: (dataDir: string, port: number, folder: string) => void): string[] {
  const { oldHome } = bridge
  publish(served.routes.dataDir, served.routes.port, join(oldHome, 'hook-routes'))
  const unlinked: string[] = []
  const serve = (source: string, place: string | null, name: string): void => {
    if (place === null || !hardLink(source, place)) unlinked.push(name)
  }
  for (const { oldFolder, folder, name } of served.sockets) {
    // An old client with no socket path in reach takes TCP: nothing to serve it here.
    for (const looked of oldSocketPaths(oldHome, oldFolder, name, served.runtime)) serve(join(folder, name), throughBridge(oldHome, looked), name)
  }
  for (const { from, name } of served.files) serve(from, throughBridge(oldHome, join(oldHome, 'connections', name)), name)
  return [...new Set(unlinked)]
}

/** Links, the real folders, the socket links (in [runtime] too, as Served names it), then ~/.harness. 'left' when something else is in it. */
export function removeBridge(bridge: BridgeRecord, stateRoot: string, runtime: string | null): 'removed' | 'left' {
  const { oldHome } = bridge
  // Found first: the links say where the old folders went.
  const socketLinks = [bridge.oldDataDir, join(oldHome, 'connections')]
    .filter((folder) => folder.startsWith(`${oldHome}/`))
    .flatMap((folder) => socketLinksOf(oldHome, folder, stateRoot, runtime))
  let left = false
  for (const name of list(oldHome)) {
    const part = bridgePart(oldHome, name)
    if (part === 'link') unlinkSync(join(oldHome, name))
    else if (part === 'folder') rmSync(join(oldHome, name), { recursive: true })
    else left = true
  }
  for (const path of socketLinks) rmSync(path, { recursive: true, force: true })
  if (left) return 'left'
  try {
    rmdirSync(oldHome)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return 'removed'
}

export function isBridge(legacy: string): boolean {
  const names = list(legacy)
  return names.length > 0 && names.every((name) => bridgePart(legacy, name) !== null)
}

/** What the bridge put at [name] in the old home: a link, one of its real folders, or nothing of its own (null). */
function bridgePart(oldHome: string, name: string): 'link' | 'folder' | null {
  const entry = lstatSync(join(oldHome, name))
  if (entry.isSymbolicLink()) return 'link'
  return (REAL_ENTRIES as readonly string[]).includes(name) && entry.isDirectory() ? 'folder' : null
}

/**
 * Where [path] really is: under the old home, through its entry's link, read and not resolved so it is spelled as the move
 * wrote it, or in a real folder of the bridge. Null when the bridge holds no such entry, as nothing else is made in it.
 */
function throughBridge(oldHome: string, path: string): string | null {
  if (!path.startsWith(`${oldHome}/`)) return path
  const [entry, ...rest] = path.slice(oldHome.length + 1).split('/')
  try {
    const part = bridgePart(oldHome, entry)
    if (part === 'link') return join(resolve(oldHome, readlinkSync(join(oldHome, entry))), ...rest)
    return part === 'folder' ? path : null
  } catch {
    return null
  }
}

/**
 * Where a client looks for socket [name] of [oldFolder] (lib/localSocket.ts socketPathIn): beside it, else its short
 * folder, in the old home for an old client and in [runtime] for today's when the account has one; none where it takes TCP.
 */
function oldSocketPaths(oldHome: string, oldFolder: string, name: string, runtime: string | null): string[] {
  const beside = join(oldFolder, name)
  if (Buffer.byteLength(beside) <= MAX_SOCKET_PATH_BYTES) return [beside]
  const short = shortFolderName(oldFolder)
  return [join(oldHome, 's', short, name), ...(runtime ? [join(runtime, short, name)] : [])]
    .filter((path) => Buffer.byteLength(path) <= MAX_SOCKET_PATH_BYTES)
}

const shortFolderName = (folder: string): string => createHash('sha256').update(folder).digest('hex').slice(0, 16)

/** [place] made a hard link to [source], unless it is one already; false when it cannot be. A source not there yet is served at the next call. */
function hardLink(source: string, place: string): boolean {
  const wanted = lstatOrNull(source)
  if (!wanted) return true
  const there = lstatOrNull(place)
  if (there && there.dev === wanted.dev && there.ino === wanted.ino) return true
  const temporary = `${place}.${process.pid}.tmp`
  // Removed once linked here, or when a file is at its name (a failed removal, an earlier process with this pid), which
  // would fail every link after; a folder at its name is not this link's.
  let linked = false
  try {
    mkdirSync(dirname(place), { recursive: true, mode: 0o700 })
    linkSync(source, temporary)
    linked = true
    // In one step: an old client finds the old socket or the new one, never none.
    renameSync(temporary, place)
    return true
  } catch {
    if (linked || lstatOrNull(temporary)?.isDirectory() === false) removeQuietly(temporary)
    return false
  }
}

/**
 * The hard links serveOldPaths can have made for [oldFolder]'s sockets. Its short folders in the state root and in
 * [runtime], named for a path only old clients use. And beside the folder's new place, a socket at a path too long for a
 * daemon to bind, where an old client's shorter path still reached it. In a real folder of the bridge they go with that folder.
 */
function socketLinksOf(oldHome: string, oldFolder: string, stateRoot: string, runtime: string | null): string[] {
  const name = shortFolderName(oldFolder)
  const short = [join(stateRoot, 's', name), ...(runtime ? [join(runtime, name)] : [])]
  const folder = throughBridge(oldHome, oldFolder)
  if (folder === null || folder === oldFolder) return short
  const beside = list(folder).filter((name) => Buffer.byteLength(join(oldFolder, name)) <= MAX_SOCKET_PATH_BYTES
    && Buffer.byteLength(join(folder, name)) > MAX_SOCKET_PATH_BYTES && lstatOrNull(join(folder, name))?.isSocket())
  return [...short, ...beside.map((name) => join(folder, name))]
}

function lstatOrNull(path: string): BigIntStats | null {
  try { return lstatSync(path, { bigint: true }) } catch { return null }
}

function list(folder: string): string[] {
  try { return readdirSync(folder) } catch { return [] }
}
