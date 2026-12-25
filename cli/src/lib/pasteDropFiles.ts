/**
 * Where bytes from a client-side paste/drop land on disk on THIS machine, and how long they stick
 * around. Three callers share this one directory and one sweep:
 *
 *  - `pasteImage()`'s no-native-clipboard fallback (osClipboard.ts returned 'unavailable') — needs
 *    the file only long enough for the OS to ingest it on a successful clipboard write, but on the
 *    fallback path the path itself is what gets pasted, so it has to keep resolving afterwards.
 *  - `pasteFile()` (a dropped non-image file) — ALWAYS just writes and pastes the path; there is no
 *    clipboard step to skip.
 *  - an upload with `keep: true`: what the owner's phone puts down for the message it sends next, which names each by its
 *    path (`takeKept`). Nothing is typed (#6162).
 *
 * All need the same thing: a durable-enough file and a bound on how much accumulates over time: a day, and 500 MB, a guest's
 * going first, then the oldest. It is kept at the daemon's start, after each file put down, and by one timer set to the end of the
 * oldest file's day: when only the next paste cleaned, the last files stayed for good (#6162).
 *
 * The sweep deletes a person's files, so it takes little: a file or a link directly in the folder, by a name the folder
 * gave. It looks with `lstat` and deletes with `unlink`, which take a link for itself and refuse a folder, so nothing
 * outside the folder is ever reached.
 */
import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync, unlinkSync, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { env } from '../config/env.js'
import { errorKind } from './log.js'

/** Where they land. */
const FOLDER = 'paste-drops'
const PASTE_DROPS_DIR = join(env.ADAPTER_DATA_DIR, FOLDER)
/** How the path of a file directly in there begins. */
const DIRECTLY_IN = PASTE_DROPS_DIR + sep
const RETENTION_MS = 24 * 60 * 60 * 1000
const MAX_BYTES = 500 * 1024 * 1024
/** How long until what could not be cleaned is tried again. */
const AGAIN_MS = 60 * 60 * 1000
/** How every name given here begins: an image's id, or the short id before a dropped file's own name, and before either the
 *  word of one kept for a message, or of one pasted into a guest's harness (a shared machine's), so that a sweep knows it. */
const OURS = /^(?:picture-|file-|guest-)?[0-9a-f]{8}-/
const GUESTS = 'guest-'
/** The whole name of a picture kept for a message, and of another file, with its own name as `cleanName` left it. */
const KEPT_PICTURE = /^picture-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/
const KEPT_FILE = /^file-[0-9a-f]{8}-(.+)$/
/** What one message may name. */
const MOST_KEPT = 10
/** The longest a file's own name may be, in bytes: Linux takes 255 in a name, the ids before it included. */
const NAME_MAX_BYTES = 200

/** The paths each `holdDrops` still holds. */
const holds = new Set<readonly string[]>()
const isHeld = (path: string): boolean => [...holds].some((paths) => paths.includes(path))

let timer: NodeJS.Timeout | undefined
let last: Promise<void> = Promise.resolve()
let waiting: Promise<void> | null = null

/** Cleans the folder and sets the timer for its next file. Never rejects. One runs at a time; asked for again before it
 *  has begun, it is the same one. */
export function sweepPasteDrops(): Promise<void> {
  return waiting ??= last = last.then(() => {
    waiting = null
    return sweep()
  })
}

/** Keeps the files at [paths], as they were given here, from every sweep until the answer is called; then they go by
 *  their day again. */
export function holdDrops(paths: readonly string[]): () => void {
  const hold = [...paths]
  holds.add(hold)
  // A held file has no timer, so its day may have passed meanwhile.
  return () => { if (holds.delete(hold)) void sweepPasteDrops() }
}

interface Drop { path: string; bytes: number; writtenAt: number }

async function sweep(): Promise<void> {
  clearTimeout(timer)
  const folder = await lstat(PASTE_DROPS_DIR).catch(() => null)
  // Not made yet, or a link in its place: what that leads to is not ours to clean.
  if (!folder?.isDirectory()) return
  let next = Infinity
  try {
    await closeToOthers(PASTE_DROPS_DIR, folder, 0o700)
    const drops = await listDrops()
    const now = Date.now()
    // Past its day each goes. Then, for the room, a guest's before any of the owner's, which it would push out; the oldest first.
    const turn = ({ path, writtenAt }: Drop) => writtenAt + RETENTION_MS <= now ? 0 : path.startsWith(DIRECTLY_IN + GUESTS) ? 1 : 2
    drops.sort((a, b) => turn(a) - turn(b) || a.writtenAt - b.writtenAt)
    let bytes = drops.reduce((sum, drop) => sum + drop.bytes, 0)
    let left = 0
    let why = ''
    for (const drop of drops) {
      if (isHeld(drop.path)) continue
      const end = drop.writtenAt + RETENTION_MS
      if (end > now && bytes <= MAX_BYTES) { next = Math.min(next, end - now); continue }
      try {
        if (await take(drop)) bytes -= drop.bytes
        else next = AGAIN_MS
      } catch (error) {
        next = AGAIN_MS
        left++
        why = errorKind(error)
      }
    }
    if (left > 0) console.warn(`[paste-drops] ${left} not removed · ${why}`)
  } catch (error) {
    next = AGAIN_MS
    console.warn(`[paste-drops] not cleaned · ${errorKind(error)}`)
  }
  if (next === Infinity) return
  // A day at most: a file dated ahead by a wrong clock could ask for more than a timer holds, which Node fires at once.
  timer = setTimeout(() => { void sweepPasteDrops() }, Math.ceil(Math.min(next, RETENTION_MS)))
  timer.unref()
}

/** The files and links given a name here. One look at a time: a full folder leaves the other threads of
 *  Node's small pool to the terminals. */
async function listDrops(): Promise<Drop[]> {
  const drops: Drop[] = []
  for (const name of await readdir(PASTE_DROPS_DIR)) {
    if (!OURS.test(name)) continue
    const path = join(PASTE_DROPS_DIR, name)
    const info = await lstat(path).catch(() => null) // gone since the listing: its paste took it back
    if (!info?.isFile() && !info?.isSymbolicLink()) continue
    // One with another name elsewhere is not ours alone: its mode would change there too.
    if (info.isFile() && info.nlink === 1) await closeToOthers(path, info, 0o600)
    drops.push({ path, bytes: info.size, writtenAt: info.mtimeMs })
  }
  return drops
}

/** Deletes [drop]: true once it is gone, false when it stays, as it is another file by now or a message holds it. */
async function take(drop: Drop): Promise<boolean> {
  const now = await lstat(drop.path).catch(() => null)
  if (!now) return true
  // From here to the delete nothing is awaited, so nobody in this process can take hold of the file in between. Another
  // process that swaps it right here loses what it put by this name, a link or a file, never what a link leads to.
  if (now.mtimeMs !== drop.writtenAt || isHeld(drop.path)) return false
  unlinkSync(drop.path)
  return true
}

/** Sets [mode] on [path] where other accounts may read it: older builds made the folder and its files so. By a handle that
 *  follows no link, as `chmod` by name would change what one points to. Windows has no such modes. */
async function closeToOthers(path: string, info: Stats, mode: number): Promise<void> {
  if (process.platform === 'win32' || (info.mode & 0o077) === 0) return
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try { await handle.chmod(mode) } finally { await handle.close() }
  } catch { /* another account's, or a disk without modes: it is cleaned all the same */ }
}

/** Strips anything that could escape the drops directory or corrupt a path or the prompt it is typed into (separators,
 *  control characters, line breaks), caps length from the front, as the ending says what it is, and falls back to a generic
 *  name if nothing usable survives — this name is attacker/careless-client controlled (it travels over the wire as-is) and
 *  only ever used as ONE path segment, appended after a random prefix, never interpreted as a path itself. A name it has
 *  cleaned it leaves as it is, by which `keptName` knows one. */
function cleanName(name: string): string {
  const bytes = Buffer.from(name.trim().replaceAll(/[/\\\p{Cc}\p{Zl}\p{Zp}]/gu, '_'))
  let from = Math.max(0, bytes.length - NAME_MAX_BYTES)
  while ((bytes[from] & 0xc0) === 0x80) from++ // never within a character
  return bytes.subarray(from).toString().trimStart() || 'file'
}

async function putDown(name: string, bytes: Uint8Array): Promise<string> {
  await mkdir(PASTE_DROPS_DIR, { recursive: true, mode: 0o700 })
  const path = join(PASTE_DROPS_DIR, name)
  try {
    // `wx`: always a new file, never written over another or through a link.
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  } finally {
    // Not waited for, so a full folder holds no paste up. After a write that failed too: a full disk leaves half a file.
    void sweepPasteDrops()
  }
  return path
}

/** Writes `bytes` to a freshly named PNG file under the harness data dir and returns its absolute path. Used only by
 *  `pasteImage()`'s fallback path — the name is opaque (a PNG needs no recognizable name) and does
 *  not carry a client-supplied filename. [guests]: pasted into a guest's harness. */
export function writePasteImageFile(bytes: Uint8Array, guests = false): Promise<string> {
  return putDown(`${guests ? GUESTS : ''}${randomUUID()}.png`, bytes)
}

/** Writes `bytes` under a name derived from `originalFilename` (sanitized, prefixed with a short
 *  random id to avoid collisions) so the path pasted into the pane stays recognizable — e.g.
 *  `.../a1b2c3d4-report.pdf` rather than an opaque id. Used by `pasteFile()` for a dropped file. */
export function writePasteDropFile(originalFilename: string, bytes: Uint8Array, guests = false): Promise<string> {
  return putDown(`${guests ? GUESTS : ''}${randomUUID().slice(0, 8)}-${cleanName(originalFilename)}`, bytes)
}

/** Writes a picture for the message that will name it, and returns its absolute path. Its name is of a kind no paste gives,
 *  so what a message may make this computer read is known by its path alone, after a restart too. */
export function keepPicture(bytes: Uint8Array): Promise<string> {
  return putDown(`picture-${randomUUID()}.png`, bytes)
}

/** The same for any other file, under its own name as `writePasteDropFile` cleans it. */
export function keepFile(name: string, bytes: Uint8Array): Promise<string> {
  return putDown(`file-${randomUUID().slice(0, 8)}-${cleanName(name)}`, bytes)
}

/** A message whose last lines name files kept here. No sweep takes them until it has ended. */
export interface KeptMessage {
  /** The words, and under them the other files' paths. */
  words: string
  pictures: readonly string[]
  /** The message is over: its pictures go, its other files are let go to their day. Twice is once. */
  ended(): void
}

/** The name of the kept file whose path [line] is, letter for letter as it was given, else null. */
function keptName(line: string): string | null {
  if (!line.startsWith(DIRECTLY_IN)) return null
  const name = line.slice(DIRECTLY_IN.length)
  const own = KEPT_FILE.exec(name)?.[1]
  return KEPT_PICTURE.test(name) || (own !== undefined && cleanName(own) === own) ? name : null
}

/** Whether a file is there by [name], put down in the folder itself. Its real path is asked for too: a Mac's disk finds
 *  `Report.pdf` where `report.pdf` lies, whose hold no sweep would see, and a link may stand in the folder's place. */
function isThere(name: string): boolean {
  try {
    const path = DIRECTLY_IN + name
    return lstatSync(path).isFile() && realpathSync.native(path) === join(realpathSync.native(env.ADAPTER_DATA_DIR), FOLDER, name)
  } catch {
    return false
  }
}

/**
 * What a message names of the files kept here, in its last lines, one path a line. Null: its last line is none, so all of it
 * is text. 'gone': one of them is no file any more, or a link, or they are more than ten.
 *
 * Its caller asks for the owner's own phone alone: what comes back is read by this computer. Nothing is awaited, so two
 * messages keep their order, and one without files costs a look at how its last line begins.
 */
export function takeKept(text: string): KeptMessage | 'gone' | null {
  const names: string[] = []
  let end = text.length
  while (end >= 0 && names.length <= MOST_KEPT) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const name = keptName(text.slice(start, end))
    if (name === null) break
    names.unshift(name)
    end = start - 1
  }
  if (names.length === 0) return null
  if (names.length > MOST_KEPT || !names.every(isThere)) return 'gone'
  const pathsOf = (pictures: boolean) => names.filter((name) => KEPT_PICTURE.test(name) === pictures).map((name) => DIRECTLY_IN + name)
  const pictures = pathsOf(true), files = pathsOf(false)
  const letGo = holdDrops([...pictures, ...files])
  return {
    words: [text.slice(0, Math.max(0, end)), ...files].filter((part) => part !== '').join('\n'),
    pictures,
    ended: () => {
      letGo()
      for (const picture of pictures) {
        // The same message, come twice, may still be putting it in.
        if (isHeld(picture)) continue
        try { unlinkSync(picture) } catch { /* gone already, or its day takes it */ }
      }
    },
  }
}
